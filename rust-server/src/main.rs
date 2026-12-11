// rust-server/src/main.rs
mod analyzer;
mod models;

use axum::{
    extract::{Query, Request, State},
    http::{header, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use models::AggregatedWeather;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{net::SocketAddr, path::PathBuf, sync::Arc, time::Duration};
use tower_http::{compression::CompressionLayer, cors::CorsLayer, services::ServeDir};

#[derive(Clone)]
struct AppState {
    client: reqwest::Client,
    go_base_url: String,
}

#[derive(Deserialize)]
struct WeatherQuery {
    lat: Option<f64>,
    lon: Option<f64>,
    city: Option<String>,
}

#[derive(Deserialize)]
struct SearchQuery {
    q: Option<String>,
}

const DEFAULT_LAT: f64 = -23.0067;
const DEFAULT_LON: f64 = -44.3181;

fn resolve_static_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("STATIC_DIR") {
        return PathBuf::from(dir);
    }
    let local = PathBuf::from("static");
    if local.join("index.html").exists() {
        return local;
    }
    // Launched from elsewhere: target/release/<exe> -> ../../static
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|p| p.join("../../static")))
        .filter(|p| p.join("index.html").exists())
        .unwrap_or(local)
}

#[tokio::main]
async fn main() {
    let go_base = std::env::var("GO_AGGREGATOR_URL")
        .unwrap_or_else(|_| "http://127.0.0.1:8081".to_string());
    let port: u16 = std::env::var("RUST_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(3000);

    let state = Arc::new(AppState {
        client: reqwest::Client::builder()
            .timeout(Duration::from_secs(25))
            .connect_timeout(Duration::from_secs(3))
            .build()
            .expect("reqwest client"),
        go_base_url: go_base,
    });

    let static_dir = resolve_static_dir();
    let app = Router::new()
        .route("/api/health", get(health_handler))
        .route("/api/weather", get(weather_handler))
        .route("/api/future-radar", get(future_radar_handler))
        .route("/api/search", get(search_handler))
        .route("/api/reverse", get(reverse_handler))
        .nest_service("/", ServeDir::new(&static_dir))
        .layer(middleware::from_fn(cache_headers))
        .layer(CompressionLayer::new())
        .layer(CorsLayer::permissive())
        .with_state(state);

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    println!("[rust-server] serving UI ({}) + Nowcast Engine on http://{addr}", static_dir.display());
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind");
    axum::serve(listener, app).await.expect("serve");
}

async fn cache_headers(req: Request, next: Next) -> Response {
    let is_api = req.uri().path().starts_with("/api/");
    let mut res = next.run(req).await;
    let value = if is_api { "no-store" } else { "no-cache" };
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(value));
    res
}

fn bad_gateway(msg: String) -> Response {
    (StatusCode::BAD_GATEWAY, Json(json!({ "error": msg }))).into_response()
}

fn coords(params: &WeatherQuery) -> Result<(f64, f64), Response> {
    let lat = params.lat.unwrap_or(DEFAULT_LAT);
    let lon = params.lon.unwrap_or(DEFAULT_LON);
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Coordenadas fora do intervalo válido" })),
        )
            .into_response());
    }
    Ok((lat, lon))
}

async fn proxy_json(state: &AppState, path: &str, query: &[(&str, String)], what: &str) -> Response {
    let url = format!("{}{}", state.go_base_url, path);
    match state.client.get(&url).query(query).send().await {
        Ok(r) => {
            let status = r.status();
            match r.json::<Value>().await {
                Ok(v) => (status, Json(v)).into_response(),
                Err(e) => bad_gateway(format!("{what}: resposta inválida ({e})")),
            }
        }
        Err(e) => bad_gateway(format!("{what}: agregador Go inacessível ({e})")),
    }
}

async fn health_handler(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let go_ok = state
        .client
        .get(format!("{}/health", state.go_base_url))
        .timeout(Duration::from_secs(2))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false);

    Json(json!({
        "status": "ok",
        "rust_server": "ready",
        "go_aggregator": if go_ok { "connected" } else { "unreachable" }
    }))
}

async fn weather_handler(
    State(state): State<Arc<AppState>>,
    Query(params): Query<WeatherQuery>,
) -> Response {
    let (lat, lon) = match coords(&params) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let city = params.city.unwrap_or_else(|| "Angra dos Reis".to_string());

    let url = format!("{}/api/weather", state.go_base_url);
    let resp = state
        .client
        .get(&url)
        .query(&[("lat", lat.to_string()), ("lon", lon.to_string()), ("city", city)])
        .send()
        .await;

    match resp {
        Ok(r) if r.status().is_success() => match r.json::<AggregatedWeather>().await {
            Ok(raw) => Json(analyzer::enrich(raw)).into_response(),
            Err(e) => bad_gateway(format!("Erro ao decodificar agregador Go: {e}")),
        },
        Ok(r) => bad_gateway(format!("Go aggregator retornou status {}", r.status())),
        Err(e) => bad_gateway(format!("Falha ao conectar ao Go aggregator: {e}")),
    }
}

async fn future_radar_handler(
    State(state): State<Arc<AppState>>,
    Query(params): Query<WeatherQuery>,
) -> Response {
    match coords(&params) {
        Ok((lat, lon)) => {
            proxy_json(
                &state,
                "/api/future-radar",
                &[("lat", lat.to_string()), ("lon", lon.to_string())],
                "Radar futuro",
            )
            .await
        }
        Err(r) => r,
    }
}

async fn reverse_handler(
    State(state): State<Arc<AppState>>,
    Query(params): Query<WeatherQuery>,
) -> Response {
    match coords(&params) {
        Ok((lat, lon)) => {
            proxy_json(
                &state,
                "/api/reverse",
                &[("lat", lat.to_string()), ("lon", lon.to_string())],
                "Geocodificação reversa",
            )
            .await
        }
        Err(r) => r,
    }
}

async fn search_handler(
    State(state): State<Arc<AppState>>,
    Query(params): Query<SearchQuery>,
) -> Response {
    let q = params.q.unwrap_or_default();
    if q.trim().chars().count() < 2 {
        return Json(json!([])).into_response();
    }
    proxy_json(&state, "/api/search", &[("q", q)], "Busca de cidades").await
}
