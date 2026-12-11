// go-aggregator/sources/climatempo.go
package sources

import (
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
)

type ClimatempoInfo struct {
	Source    string `json:"source"`
	URL       string `json:"url"`
	Status    string `json:"status"`
	CityLabel string `json:"city_label"`
	Summary   string `json:"summary"`
	TempRange string `json:"temp_range"`
	FetchedAt string `json:"fetched_at"`
}

var cityURLs = map[string]string{
	"angra dos reis": "https://www.climatempo.com.br/previsao-do-tempo/cidade/769/angradosreis-rj",
	"rio de janeiro": "https://www.climatempo.com.br/previsao-do-tempo/cidade/321/riodejaneiro-rj",
	"sao paulo":      "https://www.climatempo.com.br/previsao-do-tempo/cidade/558/saopaulo-sp",
	"belo horizonte": "https://www.climatempo.com.br/previsao-do-tempo/cidade/107/belohorizonte-mg",
	"curitiba":       "https://www.climatempo.com.br/previsao-do-tempo/cidade/271/curitiba-pr",
	"florianopolis":  "https://www.climatempo.com.br/previsao-do-tempo/cidade/377/florianopolis-sc",
	"brasilia":       "https://www.climatempo.com.br/previsao-do-tempo/cidade/61/brasilia-df",
	"salvador":       "https://www.climatempo.com.br/previsao-do-tempo/cidade/56/salvador-ba",
	"recife":         "https://www.climatempo.com.br/previsao-do-tempo/cidade/259/recife-pe",
	"fortaleza":      "https://www.climatempo.com.br/previsao-do-tempo/cidade/60/fortaleza-ce",
	"porto alegre":   "https://www.climatempo.com.br/previsao-do-tempo/cidade/363/portoalegre-rs",
	"manaus":         "https://www.climatempo.com.br/previsao-do-tempo/cidade/25/manaus-am",
}

var (
	metaDescRe = regexp.MustCompile(`(?is)<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']`)
	tempRe     = regexp.MustCompile(`(\d{1,2}°\s*/\s*\d{1,2}°|\d{1,2}°C)`)
)

func normalizeCityName(s string) string {
	r := strings.NewReplacer(
		"á", "a", "à", "a", "ã", "a", "â", "a",
		"é", "e", "ê", "e", "í", "i",
		"ó", "o", "ô", "o", "õ", "o",
		"ú", "u", "ç", "c",
	)
	return r.Replace(strings.ToLower(strings.TrimSpace(s)))
}

// FetchClimatempo retrieves supplementary forecast metadata from Climatempo for supported Brazilian cities.
func FetchClimatempo(city string) ClimatempoInfo {
	norm := normalizeCityName(city)
	targetURL, ok := cityURLs[norm]
	info := ClimatempoInfo{
		Source:    "Climatempo",
		URL:       targetURL,
		CityLabel: city,
		FetchedAt: time.Now().Format(time.RFC3339),
	}
	if !ok {
		info.Status = "not_mapped"
		info.URL = "https://www.climatempo.com.br/"
		info.Summary = "Cidade sem página mapeada no Climatempo."
		return info
	}

	req, err := http.NewRequest(http.MethodGet, targetURL, nil)
	if err != nil {
		info.Status = "unavailable"
		return info
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
	req.Header.Set("Accept-Language", "pt-BR,pt;q=0.9")

	client := &http.Client{Timeout: 6 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		info.Status = "timeout"
		info.Summary = "Climatempo indisponível no momento; usando Open-Meteo + RainViewer."
		return info
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		info.Status = "blocked_or_unavailable"
		info.Summary = "Link direto disponível para consulta; dados em tempo real via Open-Meteo + RainViewer."
		return info
	}

	bodyBytes, err := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if err != nil {
		info.Status = "read_error"
		return info
	}
	html := string(bodyBytes)

	if m := metaDescRe.FindStringSubmatch(html); len(m) > 1 {
		info.Summary = strings.TrimSpace(m[1])
	}
	if m := tempRe.FindString(info.Summary); m != "" {
		info.TempRange = m
	}

	if info.Summary == "" {
		info.Summary = "Página Climatempo acessível para referência."
	}
	info.Status = "ok"
	return info
}
