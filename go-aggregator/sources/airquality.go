// go-aggregator/sources/airquality.go
package sources

import "fmt"

type AirQuality struct {
	Current struct {
		Time            string   `json:"time"`
		UsAqi           *float64 `json:"us_aqi"`
		EuropeanAqi     *float64 `json:"european_aqi"`
		Pm10            *float64 `json:"pm10"`
		Pm25            *float64 `json:"pm2_5"`
		Ozone           *float64 `json:"ozone"`
		NitrogenDioxide *float64 `json:"nitrogen_dioxide"`
		CarbonMonoxide  *float64 `json:"carbon_monoxide"`
	} `json:"current"`
}

func FetchAirQuality(lat, lon float64) (*AirQuality, error) {
	endpoint := fmt.Sprintf(
		"https://air-quality-api.open-meteo.com/v1/air-quality?latitude=%.4f&longitude=%.4f"+
			"&current=us_aqi,european_aqi,pm10,pm2_5,ozone,nitrogen_dioxide,carbon_monoxide&timezone=auto",
		lat, lon,
	)
	var data AirQuality
	if err := getJSON(endpoint, &data); err != nil {
		return nil, err
	}
	return &data, nil
}
