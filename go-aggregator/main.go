// go-aggregator/main.go
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"climatemporeal/aggregator/cache"
	"climatemporeal/aggregator/sources"
)

type AggregatedWeather struct {
	City         string                      `json:"city"`
	Latitude     float64                     `json:"latitude"`
	Longitude    float64                     `json:"longitude"`
	FetchedAt    string                      `json:"fetched_at"`
	OpenMeteo    *sources.OpenMeteoResponse  `json:"open_meteo"`
	RainViewer   *sources.RainViewerResponse `json:"rain_viewer"`
	AirQuality   *sources.AirQuality         `json:"air_quality"`
	Climatempo   sources.ClimatempoInfo      `json:"climatempo"`
	StaleSources []string                    `json:"stale_sources,omitempty"`
	Errors       []string                    `json:"errors,omitempty"`
}

const (
	defaultLat  = -23.0067
	defaultLon  = -44.3181
	defaultCity = "Angra dos Reis"
)

func parseCoord(q string, def, limit float64) (float64, error) {
	if q == "" {
		return def, nil
	}
	v, err := strconv.ParseFloat(q, 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) || v < -limit || v > limit {
		return 0, errors.New("coordenada inválida")
	}
	return v, nil
}

func parseCoords(r *http.Request) (float64, float64, error) {
	q := r.URL.Query()
	lat, err := parseCoord(q.Get("lat"), defaultLat, 90)
	if err != nil {
		return 0, 0, err
	}
	lon, err := parseCoord(q.Get("lon"), defaultLon, 180)
	if err != nil {
		return 0, 0, err
	}
	return lat, lon, nil
}

func fetchTyped[T any](c *cache.TTLCache, key string, ttl time.Duration, fn func() (T, error)) (T, bool, error) {
	v, stale, err := c.Fetch(key, ttl, func() (any, error) { return fn() })
	if err != nil {
		var zero T
		return zero, false, err
	}
	return v.(T), stale, nil
}

func main() {
	port := os.Getenv("GO_PORT")
	if port == "" {
		port = "8081"
	}

	c := cache.New()
	mux := http.NewServeMux()

	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{
			"status":  "ok",
			"service": "go-weather-aggregator",
		})
	})

	mux.HandleFunc("/api/weather", func(w http.ResponseWriter, r *http.Request) {
		lat, lon, err := parseCoords(r)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		city := strings.TrimSpace(r.URL.Query().Get("city"))
		if city == "" {
			city = defaultCity
		}
		if len(city) > 120 {
			city = city[:120]
		}

		res := AggregatedWeather{
			City:      city,
			Latitude:  lat,
			Longitude: lon,
			FetchedAt: time.Now().Format(time.RFC3339),
		}
		var (
			wg sync.WaitGroup
			mu sync.Mutex
		)
		note := func(name string, stale bool, err error) {
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				res.Errors = append(res.Errors, name+": "+err.Error())
			} else if stale {
				res.StaleSources = append(res.StaleSources, name)
			}
		}

		wg.Add(4)
		go func() {
			defer wg.Done()
			d, stale, err := fetchTyped(c, fmt.Sprintf("om:%.3f:%.3f", lat, lon), 3*time.Minute,
				func() (*sources.OpenMeteoResponse, error) { return sources.FetchOpenMeteo(lat, lon) })
			mu.Lock()
			res.OpenMeteo = d
			mu.Unlock()
			note("open-meteo", stale, err)
		}()
		go func() {
			defer wg.Done()
			d, stale, err := fetchTyped(c, "rainviewer", 2*time.Minute, sources.FetchRainViewer)
			mu.Lock()
			res.RainViewer = d
			mu.Unlock()
			note("rainviewer", stale, err)
		}()
		go func() {
			defer wg.Done()
			d, stale, err := fetchTyped(c, fmt.Sprintf("aq:%.2f:%.2f", lat, lon), 20*time.Minute,
				func() (*sources.AirQuality, error) { return sources.FetchAirQuality(lat, lon) })
			mu.Lock()
			res.AirQuality = d
			mu.Unlock()
			note("air-quality", stale, err)
		}()
		go func() {
			defer wg.Done()
			d, _, _ := fetchTyped(c, "ct:"+strings.ToLower(city), 30*time.Minute,
				func() (sources.ClimatempoInfo, error) { return sources.FetchClimatempo(city), nil })
			mu.Lock()
			res.Climatempo = d
			mu.Unlock()
		}()
		wg.Wait()

		writeJSON(w, http.StatusOK, res)
	})

	mux.HandleFunc("/api/radar", func(w http.ResponseWriter, r *http.Request) {
		d, _, err := fetchTyped(c, "rainviewer", 2*time.Minute, sources.FetchRainViewer)
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, d)
	})

	mux.HandleFunc("/api/search", func(w http.ResponseWriter, r *http.Request) {
		q := strings.TrimSpace(r.URL.Query().Get("q"))
		if len([]rune(q)) < 2 || len(q) > 100 {
			writeJSON(w, http.StatusOK, []sources.GeocodingResult{})
			return
		}
		results, _, err := fetchTyped(c, "search:"+strings.ToLower(q), 24*time.Hour,
			func() ([]sources.GeocodingResult, error) { return sources.SearchCities(q) })
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		if results == nil {
			results = []sources.GeocodingResult{}
		}
		writeJSON(w, http.StatusOK, results)
	})

	mux.HandleFunc("/api/reverse", func(w http.ResponseWriter, r *http.Request) {
		lat, lon, err := parseCoords(r)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		d, _, err := fetchTyped(c, fmt.Sprintf("rev:%.3f:%.3f", lat, lon), 7*24*time.Hour,
			func() (*sources.ReverseResult, error) { return sources.ReverseGeocode(lat, lon) })
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, d)
	})

	mux.HandleFunc("/api/future-radar", func(w http.ResponseWriter, r *http.Request) {
		lat, lon, err := parseCoords(r)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		// 49 grid points cost 49 Open-Meteo calls: cache coarsely (model data moves every 15 min).
		grid, _, err := fetchTyped(c, fmt.Sprintf("future:%.2f:%.2f", lat, lon), 10*time.Minute,
			func() (*sources.FutureRadarResponse, error) { return sources.FetchSpatialNowcast(lat, lon) })
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, grid)
	})

	addr := "127.0.0.1:" + port
	srv := &http.Server{
		Addr:              addr,
		Handler:           withRecover(withCORS(mux)),
		ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout:      40 * time.Second,
		IdleTimeout:       90 * time.Second,
	}
	log.Printf("[go-aggregator] listening on http://%s", addr)
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func withRecover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("[go-aggregator] panic em %s: %v", r.URL.Path, rec)
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "erro interno"})
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}
