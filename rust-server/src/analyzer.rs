// rust-server/src/analyzer.rs
use crate::models::{
    AggregatedWeather, EnrichedWeatherResponse, Insights, NowcastSlice, OpenMeteoData, RainEtaSummary,
    RainPoint,
};

const WET_MM_15: f64 = 0.05;
const DRY_MM_15: f64 = 0.03;

/// Classifies a 15-minute accumulation using the equivalent hourly rate (WMO-style bands).
pub fn classify_precipitation(mm_per_15m: f64) -> &'static str {
    let rate = mm_per_15m * 4.0;
    if rate <= 0.1 {
        "Sem chuva"
    } else if rate < 0.5 {
        "Chuvisco"
    } else if rate < 2.5 {
        "Chuva fraca"
    } else if rate < 7.6 {
        "Chuva moderada"
    } else if rate < 30.0 {
        "Chuva forte"
    } else {
        "Tempestade"
    }
}

pub fn wmo_label_pt(code: i32) -> &'static str {
    match code {
        0 => "Céu limpo",
        1 => "Predominantemente limpo",
        2 => "Parcialmente nublado",
        3 => "Nublado / Encoberto",
        45 | 48 => "Nevoeiro",
        51 | 53 | 55 => "Garoa / Chuvisco",
        56 | 57 => "Garoa congelante",
        61 => "Chuva fraca",
        63 => "Chuva moderada",
        65 => "Chuva forte",
        66 | 67 => "Chuva congelante",
        71 | 73 | 75 | 77 => "Neve",
        80 => "Pancadas leves",
        81 => "Pancadas moderadas",
        82 => "Pancadas fortes",
        85 | 86 => "Pancadas de neve",
        95 => "Trovoada",
        96 | 99 => "Trovoada com granizo",
        _ => "Condição variável",
    }
}

fn interp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t.clamp(0.0, 1.0)
}

fn round_to(v: f64, places: i32) -> f64 {
    let f = 10f64.powi(places);
    (v * f).round() / f
}

fn hhmm(ts: Option<&String>) -> String {
    ts.and_then(|s| s.get(11..16)).unwrap_or("--:--").to_string()
}

fn fmt_minutes(m: i32) -> String {
    if m < 60 {
        format!("{m} min")
    } else if m % 60 == 0 {
        format!("{}h", m / 60)
    } else {
        format!("{}h{:02}", m / 60, m % 60)
    }
}

fn find_current_15m_index(om: &OpenMeteoData) -> usize {
    let cur = om.current.time.as_str();
    om.minutely_15
        .time
        .iter()
        .position(|ts| ts.as_str() >= cur)
        .unwrap_or(0)
}

fn find_current_hour_index(om: &OpenMeteoData) -> usize {
    let t = &om.current.time;
    let cur_prefix = t.get(..13).unwrap_or(t.as_str());
    om.hourly
        .time
        .iter()
        .position(|ts| ts.starts_with(cur_prefix))
        .unwrap_or(0)
}

fn at<T: Copy>(v: &[T], idx: usize, fallback: T) -> T {
    v.get(idx).copied().unwrap_or(fallback)
}

fn build_nowcast_slices(om: &OpenMeteoData) -> Vec<NowcastSlice> {
    let base_15m = find_current_15m_index(om);
    let base_hr = find_current_hour_index(om);
    let m15 = &om.minutely_15;
    let hr = &om.hourly;
    let last_15 = m15.precipitation.len().saturating_sub(1);
    let last_hr = hr.cloud_cover.len().saturating_sub(1);

    let targets: [(&str, i32); 10] = [
        ("Agora", 0),
        ("+10 min", 10),
        ("+20 min", 20),
        ("+30 min", 30),
        ("+45 min", 45),
        ("+1 hora", 60),
        ("+2 horas", 120),
        ("+3 horas", 180),
        ("+6 horas", 360),
        ("+12 horas", 720),
    ];

    targets
        .iter()
        .map(|&(label, mins)| {
            let exact_15m = base_15m as f64 + mins as f64 / 15.0;
            let idx0 = (exact_15m.floor() as usize).min(last_15);
            let idx1 = (idx0 + 1).min(last_15);
            let frac_15m = exact_15m.fract();

            let exact_hr = base_hr as f64 + mins as f64 / 60.0;
            let h0 = (exact_hr.floor() as usize).min(last_hr);
            let h1 = (h0 + 1).min(last_hr);
            let frac_hr = exact_hr.fract();

            let c = &om.current;
            let (precip, wind, cloud, code, is_day) = if mins == 0 {
                (c.precipitation, c.wind_speed_10m, c.cloud_cover, c.weather_code, c.is_day)
            } else {
                let p0 = at(&m15.precipitation, idx0, c.precipitation);
                let p1 = at(&m15.precipitation, idx1, p0);
                let w0 = at(&m15.wind_speed_10m, idx0, c.wind_speed_10m);
                let w1 = at(&m15.wind_speed_10m, idx1, w0);
                let c0 = at(&hr.cloud_cover, h0, c.cloud_cover);
                let c1 = at(&hr.cloud_cover, h1, c0);
                // Hourly code is steadier than the interpolated 15-min one beyond the first hour.
                let code = if mins >= 60 {
                    at(&hr.weather_code, (exact_hr.round() as usize).min(last_hr), c.weather_code)
                } else {
                    at(&m15.weather_code, idx0, c.weather_code)
                };
                (
                    round_to(interp(p0, p1, frac_15m), 2),
                    round_to(interp(w0, w1, frac_15m), 1),
                    interp(c0, c1, frac_hr).round(),
                    code,
                    at(&hr.is_day, h0, 1),
                )
            };

            let prob0 = at(&hr.precipitation_probability, h0, 0.0);
            let prob1 = at(&hr.precipitation_probability, h1, prob0);

            NowcastSlice {
                label: label.to_string(),
                offset_minutes: mins,
                precipitation_mm: precip,
                rain_probability_pct: interp(prob0, prob1, frac_hr).round(),
                cloud_cover_pct: cloud,
                wind_kmh: wind,
                intensity: classify_precipitation(precip).to_string(),
                weather_label: wmo_label_pt(code).to_string(),
                weather_code: code,
                is_day,
            }
        })
        .collect()
}

fn build_rain_timeline(om: &OpenMeteoData) -> Vec<RainPoint> {
    let base = find_current_15m_index(om);
    let m15 = &om.minutely_15;
    (0..16)
        .filter_map(|step| {
            let idx = base + step;
            let mm = *m15.precipitation.get(idx)?;
            Some(RainPoint {
                offset_minutes: (step as i32) * 15,
                time: hhmm(m15.time.get(idx)),
                precipitation_mm: round_to(mm, 2),
                intensity: classify_precipitation(mm).to_string(),
            })
        })
        .collect()
}

fn compute_rain_eta(om: &OpenMeteoData) -> RainEtaSummary {
    let base = find_current_15m_index(om);
    let c = &om.current;
    let p = &om.minutely_15.precipitation;
    let times = &om.minutely_15.time;
    let is_raining_now =
        c.precipitation > WET_MM_15 || c.rain > WET_MM_15 || c.showers > WET_MM_15;

    let mut max_rain = c.precipitation;
    let mut peak: Option<(i32, f64)> = None;
    let mut arrives_in: Option<(i32, usize)> = None;
    let mut clears_in: Option<(i32, usize)> = None;

    let end = (base + 48).min(p.len());
    for (step, idx) in (base..end).enumerate() {
        let mm = p[idx];
        let mins = (step as i32) * 15;
        max_rain = max_rain.max(mm);
        if mm > WET_MM_15 && peak.map_or(true, |(_, pm)| mm > pm) {
            peak = Some((mins, mm));
        }
        if mins == 0 {
            continue;
        }
        if is_raining_now {
            // Require two dry slots in a row so a 15-min gap doesn't count as "passing".
            let next_dry = p.get(idx + 1).map_or(true, |&n| n <= DRY_MM_15);
            if clears_in.is_none() && mm <= DRY_MM_15 && next_dry {
                clears_in = Some((mins, idx));
            }
        } else if arrives_in.is_none() && mm > WET_MM_15 {
            arrives_in = Some((mins, idx));
        }
    }

    let peak_in_minutes = peak.map(|(m, _)| m);
    let peak_mm = round_to(peak.map_or(0.0, |(_, mm)| mm), 2);
    let max_rain_12h_mm = round_to(max_rain, 2);
    let peak_text = match peak {
        Some((m, mm)) if m > 0 => format!(
            " Pico de {} ({:.1} mm/h) em ~{}.",
            classify_precipitation(mm).to_lowercase(),
            mm * 4.0,
            fmt_minutes(m)
        ),
        _ => String::new(),
    };

    if is_raining_now {
        let rate = c.precipitation.max(c.rain) * 4.0;
        let (headline, detail) = match clears_in {
            Some((m, idx)) if m <= 90 => (
                format!("Chuva passando em ~{} (às {})", fmt_minutes(m), hhmm(times.get(idx))),
                format!(
                    "{} agora ({rate:.1} mm/h), com tendência de parar em cerca de {}.{peak_text}",
                    classify_precipitation(c.precipitation.max(c.rain)),
                    fmt_minutes(m)
                ),
            ),
            Some((m, idx)) => (
                format!("Chuva continua até ~{} ({})", hhmm(times.get(idx)), fmt_minutes(m)),
                format!("Chuva ativa agora ({rate:.1} mm/h). Previsão de parar em {}.{peak_text}", fmt_minutes(m)),
            ),
            None => (
                "Chuva persistente nas próximas horas".to_string(),
                format!(
                    "Precipitação contínua prevista nas próximas 12h (pico de {:.1} mm/h).",
                    max_rain * 4.0
                ),
            ),
        };
        return RainEtaSummary {
            status: "raining".into(),
            headline,
            detail,
            is_raining_now: true,
            arrives_in_minutes: None,
            clears_in_minutes: clears_in.map(|(m, _)| m),
            peak_in_minutes,
            peak_mm,
            max_rain_12h_mm,
        };
    }

    if let Some((m, idx)) = arrives_in {
        let when = hhmm(times.get(idx));
        let headline = if m <= 30 {
            format!("Chuva chegando em ~{m} min! (às {when})")
        } else {
            format!("Chuva prevista em ~{} (às {when})", fmt_minutes(m))
        };
        let first_mm = p.get(idx).copied().unwrap_or(0.0);
        return RainEtaSummary {
            status: "approaching".into(),
            headline,
            detail: format!(
                "Começa como {}.{peak_text} Acompanhe a aproximação no radar ao vivo.",
                classify_precipitation(first_mm).to_lowercase()
            ),
            is_raining_now: false,
            arrives_in_minutes: Some(m),
            clears_in_minutes: None,
            peak_in_minutes,
            peak_mm,
            max_rain_12h_mm,
        };
    }

    // No rain in the 15-min series: fall back to hourly probability for a softer heads-up.
    let base_hr = find_current_hour_index(om);
    let hr = &om.hourly;
    let possible = (1..=12).find_map(|h| {
        let idx = base_hr + h;
        let prob = *hr.precipitation_probability.get(idx)?;
        (prob >= 50.0).then(|| (h, prob, hhmm(hr.time.get(idx))))
    });

    if let Some((h, prob, when)) = possible {
        return RainEtaSummary {
            status: "possible".into(),
            headline: format!("Possível chuva por volta das {when} ({prob:.0}%)"),
            detail: format!(
                "Os modelos indicam {prob:.0}% de chance de chuva em ~{h}h, sem sinal forte no nowcast de 15 min ainda."
            ),
            is_raining_now: false,
            arrives_in_minutes: None,
            clears_in_minutes: None,
            peak_in_minutes,
            peak_mm,
            max_rain_12h_mm,
        };
    }

    RainEtaSummary {
        status: "clear".into(),
        headline: "Sem chuva prevista nas próximas 12 horas".into(),
        detail: format!(
            "Cobertura de nuvens em {:.0}%. Acompanhe o movimento das nuvens pelo satélite.",
            c.cloud_cover
        ),
        is_raining_now: false,
        arrives_in_minutes: None,
        clears_in_minutes: None,
        peak_in_minutes,
        peak_mm,
        max_rain_12h_mm,
    }
}

fn dew_point(temp_c: f64, rh: f64) -> f64 {
    let (a, b) = (17.62, 243.12);
    let gamma = (rh.clamp(1.0, 100.0) / 100.0).ln() + a * temp_c / (b + temp_c);
    b * gamma / (a - gamma)
}

fn comfort_label(dp: f64) -> &'static str {
    match dp {
        d if d < 10.0 => "Ar seco",
        d if d < 16.0 => "Confortável",
        d if d < 19.0 => "Levemente úmido",
        d if d < 22.0 => "Abafado",
        d if d < 25.0 => "Muito abafado",
        _ => "Opressivo",
    }
}

fn beaufort(kmh: f64) -> (u8, &'static str) {
    const LIMITS: [f64; 12] = [1.0, 6.0, 12.0, 20.0, 29.0, 39.0, 50.0, 62.0, 75.0, 89.0, 103.0, 118.0];
    const LABELS: [&str; 13] = [
        "Calmaria", "Aragem", "Brisa leve", "Brisa fraca", "Brisa moderada", "Brisa forte",
        "Vento fresco", "Vento forte", "Ventania", "Ventania forte", "Tempestade",
        "Tempestade violenta", "Furacão",
    ];
    let n = LIMITS.iter().filter(|&&l| kmh >= l).count();
    (n as u8, LABELS[n])
}

fn aqi_info(us_aqi: f64) -> (u8, &'static str) {
    match us_aqi {
        a if a <= 50.0 => (1, "Boa"),
        a if a <= 100.0 => (2, "Moderada"),
        a if a <= 150.0 => (3, "Ruim p/ sensíveis"),
        a if a <= 200.0 => (4, "Ruim"),
        a if a <= 300.0 => (5, "Muito ruim"),
        _ => (6, "Perigosa"),
    }
}

fn build_insights(om: &OpenMeteoData, aq: Option<&serde_json::Value>) -> Insights {
    let c = &om.current;
    let base_hr = find_current_hour_index(om);
    let dp = dew_point(c.temperature_2m, c.relative_humidity_2m);
    let (bf, bf_label) = beaufort(c.wind_speed_10m);

    let p_now = at(&om.hourly.pressure_msl, base_hr, c.pressure_msl);
    let p_3h = at(&om.hourly.pressure_msl, base_hr + 3, p_now);
    let delta = round_to(p_3h - p_now, 1);
    let trend = if delta >= 1.5 {
        "Subindo (tempo firmando)"
    } else if delta <= -1.5 {
        "Caindo (pode piorar)"
    } else {
        "Estável"
    };

    let aqi = aq
        .and_then(|v| v.pointer("/current/us_aqi"))
        .and_then(|v| v.as_f64());
    let aqi_meta = aqi.map(aqi_info);

    let d = &om.daily;
    let tmax = d.temperature_2m_max.first().copied();
    let tmin = d.temperature_2m_min.first().copied();
    let mut summary = format!(
        "{:.0}°C agora, sensação de {:.0}°C, {}.",
        c.temperature_2m.round(),
        c.apparent_temperature.round(),
        wmo_label_pt(c.weather_code).to_lowercase()
    );
    if let (Some(hi), Some(lo)) = (tmax, tmin) {
        summary.push_str(&format!(" Hoje entre {:.0}° e {:.0}°.", lo.round(), hi.round()));
    }
    if c.wind_gusts_10m >= 50.0 {
        summary.push_str(&format!(" Rajadas fortes de até {:.0} km/h.", c.wind_gusts_10m.round()));
    }

    Insights {
        dew_point_c: round_to(dp, 1),
        comfort: comfort_label(dp).into(),
        beaufort: bf,
        beaufort_label: bf_label.into(),
        gust_kmh: round_to(c.wind_gusts_10m, 0),
        pressure_hpa: round_to(c.pressure_msl, 0),
        pressure_trend: trend.into(),
        pressure_delta_3h: delta,
        aqi,
        aqi_label: aqi_meta.map(|(_, l)| l.to_string()),
        aqi_level: aqi_meta.map(|(n, _)| n),
        sunshine_hours_today: d.sunshine_duration.first().map(|s| round_to(s / 3600.0, 1)),
        daylight_hours_today: d.daylight_duration.first().map(|s| round_to(s / 3600.0, 1)),
        summary,
    }
}

pub fn enrich(raw: AggregatedWeather) -> EnrichedWeatherResponse {
    let (slices, timeline, eta, insights) = match raw.open_meteo {
        Some(ref om) => (
            build_nowcast_slices(om),
            build_rain_timeline(om),
            compute_rain_eta(om),
            Some(build_insights(om, raw.air_quality.as_ref())),
        ),
        None => (
            vec![],
            vec![],
            RainEtaSummary {
                status: "unavailable".into(),
                headline: "Dados meteorológicos temporariamente indisponíveis".into(),
                detail: "Não foi possível obter a série de previsão agora. Tentando novamente em instantes.".into(),
                is_raining_now: false,
                arrives_in_minutes: None,
                clears_in_minutes: None,
                peak_in_minutes: None,
                peak_mm: 0.0,
                max_rain_12h_mm: 0.0,
            },
            None,
        ),
    };

    EnrichedWeatherResponse {
        city: raw.city,
        latitude: raw.latitude,
        longitude: raw.longitude,
        fetched_at: raw.fetched_at,
        engine: "Rust Nowcast Engine + Go Multi-Source Aggregator".into(),
        open_meteo: raw.open_meteo,
        rain_viewer: raw.rain_viewer,
        air_quality: raw.air_quality,
        climatempo: raw.climatempo,
        nowcast_slices: slices,
        rain_timeline: timeline,
        rain_eta: eta,
        insights,
        stale_sources: raw.stale_sources,
        errors: raw.errors,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn om_with_rain(series: &[f64], now_mm: f64) -> OpenMeteoData {
        let mut om = OpenMeteoData::default();
        om.current.time = "2026-12-10T12:00".into();
        om.current.precipitation = now_mm;
        om.minutely_15.time = (0..series.len())
            .map(|i| format!("2026-12-10T{:02}:{:02}", 12 + i / 4, (i % 4) * 15))
            .collect();
        om.minutely_15.precipitation = series.to_vec();
        om
    }

    #[test]
    fn detects_arrival_with_clock_time() {
        let om = om_with_rain(&[0.0, 0.0, 0.3, 0.8, 0.2, 0.0], 0.0);
        let eta = compute_rain_eta(&om);
        assert_eq!(eta.status, "approaching");
        assert_eq!(eta.arrives_in_minutes, Some(30));
        assert_eq!(eta.peak_in_minutes, Some(45));
        assert!(eta.headline.contains("12:30"), "{}", eta.headline);
    }

    #[test]
    fn single_dry_gap_does_not_count_as_clearing() {
        let om = om_with_rain(&[0.5, 0.0, 0.4, 0.0, 0.0, 0.0], 0.5);
        let eta = compute_rain_eta(&om);
        assert_eq!(eta.status, "raining");
        assert_eq!(eta.clears_in_minutes, Some(45));
    }

    #[test]
    fn empty_series_does_not_panic() {
        let om = OpenMeteoData::default();
        let _ = build_nowcast_slices(&om);
        let _ = build_rain_timeline(&om);
        let _ = build_insights(&om, None);
        assert_eq!(compute_rain_eta(&om).status, "clear");
    }

    #[test]
    fn dew_point_is_sane() {
        let dp = dew_point(30.0, 70.0);
        assert!((dp - 23.9).abs() < 0.3, "{dp}");
    }

    #[test]
    fn beaufort_scale() {
        assert_eq!(beaufort(0.5).0, 0);
        assert_eq!(beaufort(25.0).0, 4);
        assert_eq!(beaufort(130.0).0, 12);
    }
}
