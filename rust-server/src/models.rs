// rust-server/src/models.rs
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Deserialize, Serialize, Clone)]
pub struct AggregatedWeather {
    pub city: String,
    pub latitude: f64,
    pub longitude: f64,
    pub fetched_at: String,
    pub open_meteo: Option<OpenMeteoData>,
    pub rain_viewer: Option<Value>,
    #[serde(default)]
    pub air_quality: Option<Value>,
    #[serde(default)]
    pub climatempo: Value,
    #[serde(default)]
    pub stale_sources: Vec<String>,
    #[serde(default)]
    pub errors: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
#[serde(default)]
pub struct OpenMeteoData {
    pub latitude: f64,
    pub longitude: f64,
    pub timezone: String,
    pub timezone_abbreviation: String,
    pub elevation: f64,
    pub current: CurrentWeather,
    pub minutely_15: Minutely15,
    pub hourly: HourlyWeather,
    pub daily: DailyWeather,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
#[serde(default)]
pub struct CurrentWeather {
    pub time: String,
    pub temperature_2m: f64,
    pub relative_humidity_2m: f64,
    pub apparent_temperature: f64,
    pub is_day: i32,
    pub precipitation: f64,
    pub rain: f64,
    pub showers: f64,
    pub weather_code: i32,
    pub cloud_cover: f64,
    pub cloud_cover_low: f64,
    pub cloud_cover_mid: f64,
    pub cloud_cover_high: f64,
    pub pressure_msl: f64,
    pub wind_speed_10m: f64,
    pub wind_direction_10m: f64,
    pub wind_gusts_10m: f64,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
#[serde(default)]
pub struct Minutely15 {
    pub time: Vec<String>,
    pub precipitation: Vec<f64>,
    pub rain: Vec<f64>,
    pub weather_code: Vec<i32>,
    pub visibility: Vec<f64>,
    pub wind_speed_10m: Vec<f64>,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
#[serde(default)]
pub struct HourlyWeather {
    pub time: Vec<String>,
    pub temperature_2m: Vec<f64>,
    pub relative_humidity_2m: Vec<f64>,
    pub precipitation_probability: Vec<f64>,
    pub precipitation: Vec<f64>,
    pub rain: Vec<f64>,
    pub weather_code: Vec<i32>,
    pub cloud_cover: Vec<f64>,
    pub cloud_cover_low: Vec<f64>,
    pub cloud_cover_mid: Vec<f64>,
    pub cloud_cover_high: Vec<f64>,
    pub visibility: Vec<f64>,
    pub wind_speed_10m: Vec<f64>,
    pub wind_direction_10m: Vec<f64>,
    pub uv_index: Vec<f64>,
    pub apparent_temperature: Vec<f64>,
    pub wind_gusts_10m: Vec<f64>,
    pub is_day: Vec<i32>,
    pub pressure_msl: Vec<f64>,
}

#[derive(Debug, Deserialize, Serialize, Clone, Default)]
#[serde(default)]
pub struct DailyWeather {
    pub time: Vec<String>,
    pub weather_code: Vec<i32>,
    pub temperature_2m_max: Vec<f64>,
    pub temperature_2m_min: Vec<f64>,
    pub sunrise: Vec<String>,
    pub sunset: Vec<String>,
    pub uv_index_max: Vec<f64>,
    pub precipitation_sum: Vec<f64>,
    pub precipitation_probability_max: Vec<f64>,
    pub wind_speed_10m_max: Vec<f64>,
    pub sunshine_duration: Vec<f64>,
    pub daylight_duration: Vec<f64>,
    pub precipitation_hours: Vec<f64>,
}

#[derive(Debug, Serialize, Clone)]
pub struct NowcastSlice {
    pub label: String,
    pub offset_minutes: i32,
    pub precipitation_mm: f64,
    pub rain_probability_pct: f64,
    pub cloud_cover_pct: f64,
    pub wind_kmh: f64,
    pub intensity: String,
    pub weather_label: String,
    pub weather_code: i32,
    pub is_day: i32,
}

#[derive(Debug, Serialize, Clone)]
pub struct RainPoint {
    pub offset_minutes: i32,
    pub time: String,
    pub precipitation_mm: f64,
    pub intensity: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct RainEtaSummary {
    pub status: String,
    pub headline: String,
    pub detail: String,
    pub is_raining_now: bool,
    pub arrives_in_minutes: Option<i32>,
    pub clears_in_minutes: Option<i32>,
    pub peak_in_minutes: Option<i32>,
    pub peak_mm: f64,
    pub max_rain_12h_mm: f64,
}

#[derive(Debug, Serialize, Clone)]
pub struct Insights {
    pub dew_point_c: f64,
    pub comfort: String,
    pub beaufort: u8,
    pub beaufort_label: String,
    pub gust_kmh: f64,
    pub pressure_hpa: f64,
    pub pressure_trend: String,
    pub pressure_delta_3h: f64,
    pub aqi: Option<f64>,
    pub aqi_label: Option<String>,
    pub aqi_level: Option<u8>,
    pub sunshine_hours_today: Option<f64>,
    pub daylight_hours_today: Option<f64>,
    pub summary: String,
}

#[derive(Debug, Serialize)]
pub struct EnrichedWeatherResponse {
    pub city: String,
    pub latitude: f64,
    pub longitude: f64,
    pub fetched_at: String,
    pub engine: String,
    pub open_meteo: Option<OpenMeteoData>,
    pub rain_viewer: Option<Value>,
    pub air_quality: Option<Value>,
    pub climatempo: Value,
    pub nowcast_slices: Vec<NowcastSlice>,
    pub rain_timeline: Vec<RainPoint>,
    pub rain_eta: RainEtaSummary,
    pub insights: Option<Insights>,
    pub stale_sources: Vec<String>,
    pub errors: Vec<String>,
}
