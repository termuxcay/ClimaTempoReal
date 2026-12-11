<div align="center">

# 🌤️ ClimaTempoReal

**Previsão do tempo de verdade: rápida, aberta e sem enrolação.**
Radar de chuva ao vivo, satélite de nuvens e previsão minuto a minuto.
Sem anúncios, sem pop-ups e sem cobrar por dado que já é público.

### [▶ Abrir o site](https://termuxcay.github.io/ClimaTempoReal/)

[![Deploy](https://github.com/termuxcay/ClimaTempoReal/actions/workflows/pages.yml/badge.svg)](https://github.com/termuxcay/ClimaTempoReal/actions/workflows/pages.yml)
[![CI](https://github.com/termuxcay/ClimaTempoReal/actions/workflows/ci.yml/badge.svg)](https://github.com/termuxcay/ClimaTempoReal/actions/workflows/ci.yml)
![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-38bdf8)
![Sem anúncios](https://img.shields.io/badge/an%C3%BAncios-zero-22c55e)
![Sem API key](https://img.shields.io/badge/API%20key-n%C3%A3o%20precisa-f59e0b)

<img src="docs/screenshot.png" alt="ClimaTempoReal: radar e satélite sobre São Paulo" width="900" />

</div>

---

## Por que esse projeto existe

A gente cansou dos sites de previsão do tempo.

Você só queria saber **se vai chover daqui a 20 minutos** e precisava:

- fechar um pop-up pedindo para ativar notificações;
- fechar outro pedindo para aceitar cookies;
- esperar um vídeo de anúncio carregar antes do mapa;
- descobrir que o radar "avançado" ou a previsão por hora é **recurso pago**;
- aguentar a página pesada travando o celular.

O pior é que quase tudo isso vem de **dados públicos**. Os modelos meteorológicos, as imagens de satélite da NASA e os radares são abertos e gratuitos. Esses sites pegam esses dados, enchem de propaganda e ainda cobram para mostrar uma parte deles.

O **ClimaTempoReal** faz o contrário: pega as mesmas fontes abertas e mostra tudo de uma vez, numa página leve, rápida e limpa.

> **Nossos princípios**
> - **Zero anúncios e zero pop-ups.** A informação aparece assim que a página abre.
> - **Nada atrás de paywall.** Dado público continua público.
> - **Sem cadastro, sem rastreamento e sem cookies de terceiros.** Seus locais favoritos ficam só no seu navegador.
> - **Rápido.** Sem framework pesado: HTML, CSS e JavaScript puro.
> - **Código aberto.** Dá para auditar, copiar, melhorar e hospedar a sua própria versão.

---

## O que ele faz

| | |
|---|---|
| ☔ **Aviso de chuva com horário** | "Chuva chegando em ~20 min (às 14:35)", quando ela para e qual o pico, em mm/h |
| 🛰️ **Radar + satélite animados** | Últimas 2h de radar real (RainViewer) + satélite infravermelho da NASA (GOES/Himawari) + previsão por modelo até +4h, numa só linha do tempo |
| 📊 **Chuva a cada 15 minutos** | Gráfico das próximas 4 horas, colorido por intensidade |
| 🌡️ **Próximas 24h e 7 dias** | Gráfico de temperatura com chance de chuva, mínimas, máximas, vento e UV |
| 🫁 **Qualidade do ar** | Índice AQI e PM2.5 em tempo real |
| 🧭 **Indicadores úteis** | Ponto de orvalho, sensação de abafamento, escala Beaufort, rajadas e tendência da pressão ("caindo, pode piorar") |
| 👕 **Dicas práticas** | Guarda-chuva, secar roupa, protetor solar, hidratação |
| 📍 **Qualquer ponto do mapa** | Arraste o pino ou clique no mapa; mostra o nome do bairro |
| 🔔 **Notificação de chuva** | Avisa quando a chuva estiver a até 30 minutos (opcional) |
| 🔗 **Link compartilhável** | A URL guarda o local, é só mandar para alguém |
| ⌨️ **Atalhos** | `Espaço` anima, `←` `→` navega, `R` atualiza, `/` busca |

---

## Como funciona

O projeto roda de **dois jeitos**, com o mesmo resultado:

### 1. Direto no navegador (o site hospedado)

O site no GitHub Pages não tem servidor nenhum. O arquivo [`engine.js`](rust-server/static/engine.js) consulta as APIs públicas direto do seu navegador e faz todo o cálculo do nowcast localmente. Isso permite hospedar de graça, em qualquer lugar.

### 2. Com servidor próprio (Go + Rust)

Para quem quer rodar localmente ou num servidor, com cache compartilhado:

```
 Navegador ──► Rust (Axum) :3000 ──► Go aggregator :8081 ──► Open-Meteo · RainViewer
              motor de nowcast        cache TTL, dedupe,       Qualidade do ar
              insights, gzip/brotli   retry, fallback           Nominatim · Climatempo
```

- **`go-aggregator/`**: busca as fontes em paralelo. Junta requisições iguais simultâneas numa só, tenta de novo quando a fonte falha e entrega o último dado bom se a fonte cair.
- **`rust-server/`**: calcula quando a chuva chega e quando passa, os indicadores e a grade do radar futuro, e serve a interface comprimida.

A página detecta sozinha se o servidor está disponível. Se não estiver, usa o motor do navegador.

### Fontes de dados (todas abertas e gratuitas)

| Fonte | Uso |
|---|---|
| [Open-Meteo](https://open-meteo.com/) | Previsão (15 min, horária, diária), qualidade do ar, busca de cidades |
| [RainViewer](https://www.rainviewer.com/api.html) | Radar de chuva das últimas 2 horas |
| [NASA GIBS](https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api) | Satélite infravermelho GOES-East/West e Himawari |
| [OpenStreetMap / Nominatim](https://nominatim.org/) | Mapa base e nome do bairro |

---

## Rodando localmente

**Só a interface (sem instalar nada):**

```bash
cd rust-server/static
python -m http.server 8000
# abra http://localhost:8000
```

**Com o backend Go + Rust** (requer [Go](https://go.dev/dl/) 1.24+ e [Rust](https://rustup.rs/)):

```powershell
# Windows
.\start.ps1 -Rebuild
```

```bash
# Linux / macOS
(cd go-aggregator && go build -o go-aggregator . && ./go-aggregator &)
(cd rust-server && cargo run --release)
# abra http://localhost:3000
```

Variáveis opcionais: `GO_PORT`, `RUST_PORT`, `GO_AGGREGATOR_URL`, `STATIC_DIR`.

**Testes:** `cd rust-server && cargo test --release`

---

## Contribuindo

Pull requests são bem-vindos. Algumas ideias:

- Mais idiomas (a interface hoje é em português)
- Alertas oficiais da Defesa Civil / INMET
- Modo PWA para instalar no celular e funcionar offline
- Camada de raios em tempo real

Abra uma issue contando o que você quer fazer, ou mande o PR direto.

---

## Licença e avisos

Código sob [licença MIT](LICENSE). Use, modifique e redistribua à vontade.

Os dados pertencem aos seus provedores e seguem os termos de cada um. A API gratuita do Open-Meteo é para **uso não comercial**. Se for usar comercialmente, veja os [planos deles](https://open-meteo.com/en/pricing).

A previsão do tempo é uma estimativa. Em situações de risco, siga sempre os alertas da Defesa Civil.

<div align="center">

Feito por quem só queria saber se ia chover. ☔

</div>
