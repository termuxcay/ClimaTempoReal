// go-aggregator/sources/openmeteo.go
package sources

import (
	"fmt"
	"math"
	"net/url"
	"sort"
	"strings"
	"time"
)

type OpenMeteoResponse struct {
	Latitude             float64 `json:"latitude"`
	Longitude            float64 `json:"longitude"`
	Timezone             string  `json:"timezone"`
	TimezoneAbbreviation string  `json:"timezone_abbreviation"`
	Elevation            float64 `json:"elevation"`
	Current              struct {
		Time                string  `json:"time"`
		Temperature2m       float64 `json:"temperature_2m"`
		RelativeHumidity2m  float64 `json:"relative_humidity_2m"`
		ApparentTemperature float64 `json:"apparent_temperature"`
		IsDay               int     `json:"is_day"`
		Precipitation       float64 `json:"precipitation"`
		Rain                float64 `json:"rain"`
		Showers             float64 `json:"showers"`
		WeatherCode         int     `json:"weather_code"`
		CloudCover          float64 `json:"cloud_cover"`
		CloudCoverLow       float64 `json:"cloud_cover_low"`
		CloudCoverMid       float64 `json:"cloud_cover_mid"`
		CloudCoverHigh      float64 `json:"cloud_cover_high"`
		PressureMsl         float64 `json:"pressure_msl"`
		WindSpeed10m        float64 `json:"wind_speed_10m"`
		WindDirection10m    float64 `json:"wind_direction_10m"`
		WindGusts10m        float64 `json:"wind_gusts_10m"`
	} `json:"current"`
	Minutely15 struct {
		Time          []string  `json:"time"`
		Precipitation []float64 `json:"precipitation"`
		Rain          []float64 `json:"rain"`
		WeatherCode   []int     `json:"weather_code"`
		Visibility    []float64 `json:"visibility"`
		WindSpeed10m  []float64 `json:"wind_speed_10m"`
	} `json:"minutely_15"`
	Hourly struct {
		Time                     []string  `json:"time"`
		Temperature2m            []float64 `json:"temperature_2m"`
		RelativeHumidity2m       []float64 `json:"relative_humidity_2m"`
		PrecipitationProbability []float64 `json:"precipitation_probability"`
		Precipitation            []float64 `json:"precipitation"`
		Rain                     []float64 `json:"rain"`
		WeatherCode              []int     `json:"weather_code"`
		CloudCover               []float64 `json:"cloud_cover"`
		CloudCoverLow            []float64 `json:"cloud_cover_low"`
		CloudCoverMid            []float64 `json:"cloud_cover_mid"`
		CloudCoverHigh           []float64 `json:"cloud_cover_high"`
		Visibility               []float64 `json:"visibility"`
		WindSpeed10m             []float64 `json:"wind_speed_10m"`
		WindDirection10m         []float64 `json:"wind_direction_10m"`
		UvIndex                  []float64 `json:"uv_index"`
		ApparentTemperature      []float64 `json:"apparent_temperature"`
		WindGusts10m             []float64 `json:"wind_gusts_10m"`
		IsDay                    []int     `json:"is_day"`
		PressureMsl              []float64 `json:"pressure_msl"`
	} `json:"hourly"`
	Daily struct {
		Time                        []string  `json:"time"`
		WeatherCode                 []int     `json:"weather_code"`
		Temperature2mMax            []float64 `json:"temperature_2m_max"`
		Temperature2mMin            []float64 `json:"temperature_2m_min"`
		Sunrise                     []string  `json:"sunrise"`
		Sunset                      []string  `json:"sunset"`
		UvIndexMax                  []float64 `json:"uv_index_max"`
		PrecipitationSum            []float64 `json:"precipitation_sum"`
		PrecipitationProbabilityMax []float64 `json:"precipitation_probability_max"`
		WindSpeed10mMax             []float64 `json:"wind_speed_10m_max"`
		SunshineDuration            []float64 `json:"sunshine_duration"`
		DaylightDuration            []float64 `json:"daylight_duration"`
		PrecipitationHours          []float64 `json:"precipitation_hours"`
	} `json:"daily"`
}

type GeocodingResult struct {
	ID          int     `json:"id"`
	Name        string  `json:"name"`
	Latitude    float64 `json:"latitude"`
	Longitude   float64 `json:"longitude"`
	Country     string  `json:"country"`
	CountryCode string  `json:"country_code"`
	Admin1      string  `json:"admin1"`
	Timezone    string  `json:"timezone"`
}

type geocodingAPIResponse struct {
	Results []GeocodingResult `json:"results"`
}

func FetchOpenMeteo(lat, lon float64) (*OpenMeteoResponse, error) {
	endpoint := fmt.Sprintf(
		"https://api.open-meteo.com/v1/forecast?latitude=%.4f&longitude=%.4f"+
			"&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,rain,showers,weather_code,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m"+
			"&minutely_15=precipitation,rain,weather_code,visibility,wind_speed_10m"+
			"&hourly=temperature_2m,relative_humidity_2m,precipitation_probability,precipitation,rain,weather_code,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,wind_speed_10m,wind_direction_10m,uv_index,apparent_temperature,wind_gusts_10m,is_day,pressure_msl"+
			"&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,sunshine_duration,daylight_duration,precipitation_hours"+
			"&forecast_minutely_15=48&forecast_hours=48&forecast_days=7&timezone=auto",
		lat, lon,
	)

	var data OpenMeteoResponse
	if err := getJSON(endpoint, &data); err != nil {
		return nil, err
	}
	return &data, nil
}

func SearchCities(query string) ([]GeocodingResult, error) {
	endpoint := fmt.Sprintf(
		"https://geocoding-api.open-meteo.com/v1/search?name=%s&count=8&language=pt&format=json",
		url.QueryEscape(query),
	)
	var decoded geocodingAPIResponse
	if err := getJSON(endpoint, &decoded); err != nil {
		return nil, err
	}
	return decoded.Results, nil
}

type GridPoint struct {
	Lat      float64 `json:"lat"`
	Lon      float64 `json:"lon"`
	PrecipMm float64 `json:"precip_mm"`
	CloudPct float64 `json:"cloud_pct"`
}

type FutureRadarFrame struct {
	OffsetMinutes int         `json:"offset_minutes"`
	Label         string      `json:"label"`
	Timestamp     int64       `json:"timestamp"`
	Points        []GridPoint `json:"points"`
}

type FutureRadarResponse struct {
	CenterLat float64            `json:"center_lat"`
	CenterLon float64            `json:"center_lon"`
	StepDeg   float64            `json:"step_deg"`
	GridSize  int                `json:"grid_size"`
	Frames    []FutureRadarFrame `json:"frames"`
}

type multiPointOM struct {
	Latitude   float64 `json:"latitude"`
	Longitude  float64 `json:"longitude"`
	Minutely15 struct {
		Time          []string  `json:"time"`
		Precipitation []float64 `json:"precipitation"`
	} `json:"minutely_15"`
	Hourly struct {
		Time       []string  `json:"time"`
		CloudCover []float64 `json:"cloud_cover"`
	} `json:"hourly"`
}

func parseGMTTimes(ts []string) []int64 {
	out := make([]int64, 0, len(ts))
	for _, s := range ts {
		t, err := time.Parse("2006-01-02T15:04", s)
		if err != nil {
			return out
		}
		out = append(out, t.Unix())
	}
	return out
}

// sampleAt linearly interpolates a time series at unix time t (clamped at the ends).
func sampleAt(times []int64, vals []float64, t int64) float64 {
	n := min(len(times), len(vals))
	if n == 0 {
		return 0
	}
	if t <= times[0] {
		return vals[0]
	}
	if t >= times[n-1] {
		return vals[n-1]
	}
	i := sort.Search(n, func(i int) bool { return times[i] > t })
	t0, t1 := times[i-1], times[i]
	frac := float64(t-t0) / float64(t1-t0)
	return vals[i-1] + (vals[i]-vals[i-1])*frac
}

const (
	futureGridN    = 7
	futureGridStep = 0.35
)

// FetchSpatialNowcast builds a 7x7 grid (~240km x 240km) around (lat, lon) for the
// future radar/cloud animation. Rows go south->north, columns west->east.
func FetchSpatialNowcast(lat, lon float64) (*FutureRadarResponse, error) {
	half := futureGridN / 2
	var lats, lons []string
	var coords [][2]float64
	for dy := -half; dy <= half; dy++ {
		for dx := -half; dx <= half; dx++ {
			ptLat := lat + float64(dy)*futureGridStep
			ptLon := lon + float64(dx)*futureGridStep
			lats = append(lats, fmt.Sprintf("%.3f", ptLat))
			lons = append(lons, fmt.Sprintf("%.3f", ptLon))
			coords = append(coords, [2]float64{ptLat, ptLon})
		}
	}

	// GMT keeps the timestamps unambiguous so frames line up with the radar clock.
	endpoint := fmt.Sprintf(
		"https://api.open-meteo.com/v1/forecast?latitude=%s&longitude=%s"+
			"&minutely_15=precipitation&hourly=cloud_cover&past_minutely_15=2&forecast_minutely_15=20&past_hours=1&forecast_hours=6&timezone=GMT",
		strings.Join(lats, ","), strings.Join(lons, ","),
	)

	var raw []multiPointOM
	if err := getJSON(endpoint, &raw); err != nil {
		return nil, err
	}
	if len(raw) != len(coords) {
		return nil, fmt.Errorf("grade incompleta: %d/%d pontos", len(raw), len(coords))
	}

	type series struct {
		pt, ct []int64
		pv, cv []float64
	}
	ser := make([]series, len(raw))
	for i, item := range raw {
		ser[i] = series{
			pt: parseGMTTimes(item.Minutely15.Time),
			pv: item.Minutely15.Precipitation,
			ct: parseGMTTimes(item.Hourly.Time),
			cv: item.Hourly.CloudCover,
		}
	}

	horizons := []struct {
		mins  int
		label string
	}{
		{10, "+10 min"},
		{20, "+20 min"},
		{30, "+30 min"},
		{45, "+45 min"},
		{60, "+1 hora"},
		{90, "+1h30"},
		{120, "+2 horas"},
		{180, "+3 horas"},
		{240, "+4 horas"},
	}

	nowUnix := time.Now().Unix()
	frames := make([]FutureRadarFrame, 0, len(horizons))
	for _, h := range horizons {
		ts := nowUnix + int64(h.mins*60)
		pts := make([]GridPoint, len(raw))
		for i := range raw {
			// minutely_15 precipitation is the sum of the preceding 15 min: sample at the
			// end of the window that contains ts.
			pts[i] = GridPoint{
				Lat:      coords[i][0],
				Lon:      coords[i][1],
				PrecipMm: math.Round(sampleAt(ser[i].pt, ser[i].pv, ts+450)*100) / 100,
				CloudPct: math.Round(sampleAt(ser[i].ct, ser[i].cv, ts)),
			}
		}
		frames = append(frames, FutureRadarFrame{
			OffsetMinutes: h.mins,
			Label:         h.label,
			Timestamp:     ts,
			Points:        pts,
		})
	}

	return &FutureRadarResponse{
		CenterLat: lat,
		CenterLon: lon,
		StepDeg:   futureGridStep,
		GridSize:  futureGridN,
		Frames:    frames,
	}, nil
}
