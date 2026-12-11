// go-aggregator/sources/reverse.go
package sources

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"
)

type ReverseResult struct {
	Label   string `json:"label"`
	Name    string `json:"name"`
	City    string `json:"city"`
	State   string `json:"state"`
	Country string `json:"country"`
}

// Nominatim usage policy: max 1 req/s and an identifying User-Agent.
var (
	nominatimMu   sync.Mutex
	nominatimLast time.Time
)

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if v != "" {
			return v
		}
	}
	return ""
}

func ReverseGeocode(lat, lon float64) (*ReverseResult, error) {
	nominatimMu.Lock()
	if wait := time.Until(nominatimLast.Add(1100 * time.Millisecond)); wait > 0 {
		time.Sleep(wait)
	}
	nominatimLast = time.Now()
	nominatimMu.Unlock()

	endpoint := fmt.Sprintf(
		"https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=%.5f&lon=%.5f&zoom=16&addressdetails=1&accept-language=pt-BR",
		lat, lon,
	)
	req, err := http.NewRequest(http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "ClimaTempoReal/2.0 (self-hosted weather dashboard)")

	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("nominatim status %d", resp.StatusCode)
	}

	var raw struct {
		Name    string            `json:"name"`
		Address map[string]string `json:"address"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, err
	}
	a := raw.Address
	if a == nil {
		return nil, errors.New("local sem endereço")
	}

	city := firstNonEmpty(a["city"], a["town"], a["village"], a["municipality"], a["county"])
	hood := firstNonEmpty(a["suburb"], a["neighbourhood"], a["quarter"], a["city_district"], a["hamlet"])
	res := &ReverseResult{
		Name:    raw.Name,
		City:    city,
		State:   a["state"],
		Country: a["country"],
	}
	switch {
	case hood != "" && hood != city && city != "":
		res.Label = hood + ", " + city
	case city != "":
		res.Label = city
	case raw.Name != "":
		res.Label = raw.Name
	default:
		res.Label = firstNonEmpty(a["state"], a["country"])
	}
	if res.Label == "" {
		return nil, errors.New("local sem nome")
	}
	return res, nil
}
