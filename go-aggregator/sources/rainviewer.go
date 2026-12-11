// go-aggregator/sources/rainviewer.go
package sources

type RainViewerFrame struct {
	Time int64  `json:"time"`
	Path string `json:"path"`
}

type RainViewerResponse struct {
	Version   string `json:"version"`
	Generated int64  `json:"generated"`
	Host      string `json:"host"`
	Radar     struct {
		Past    []RainViewerFrame `json:"past"`
		Nowcast []RainViewerFrame `json:"nowcast"`
	} `json:"radar"`
	Satellite struct {
		Infrared []RainViewerFrame `json:"infrared"`
	} `json:"satellite"`
}

func FetchRainViewer() (*RainViewerResponse, error) {
	var data RainViewerResponse
	if err := getJSON("https://api.rainviewer.com/public/weather-maps.json", &data); err != nil {
		return nil, err
	}
	return &data, nil
}
