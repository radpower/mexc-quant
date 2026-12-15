use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct CloudClient {
    http: reqwest::Client,
    sse_http: reqwest::Client,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthApiResponse {
    pub ok: bool,
    pub error: Option<String>,
    pub token: Option<String>,
    pub profile_id: Option<String>,
    pub username: Option<String>,
    pub name: Option<String>,
    pub link_code: Option<String>,
    pub snapshot: Option<Value>,
}

#[derive(Debug)]
pub enum CloudRequestError {
    Unauthorized(String),
    Domain(String),
    Other(String),
}

impl CloudClient {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(28))
            .user_agent(concat!("MEXC-Quant-Rust/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("failed to build reqwest client");
        let sse_http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .user_agent(concat!("MEXC-Quant-Rust/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("failed to build reqwest sse client");
        Self { http, sse_http }
    }

    fn clean_url(base: &str) -> String {
        base.trim().trim_end_matches('/').to_string()
    }

    pub async fn login(
        &self,
        server_url: &str,
        username: &str,
        password: &str,
    ) -> Result<AuthApiResponse, String> {
        let url = format!("{}/api/v1/auth/login", Self::clean_url(server_url));
        let res = self
            .http
            .post(&url)
            .json(&json!({ "username": username, "password": password }))
            .send()
            .await
            .map_err(|e| format!("Não foi possível ligar ao servidor ({server_url}): {e}"))?;

        let status = res.status();
        let data: AuthApiResponse = res
            .json()
            .await
            .map_err(|e| format!("Resposta inválida do servidor (HTTP {status}): {e}"))?;

        if !status.is_success() || !data.ok || data.token.is_none() {
            return Err(data
                .error
                .unwrap_or_else(|| format!("Credenciais inválidas (HTTP {status})")));
        }
        Ok(data)
    }

    pub async fn register(
        &self,
        server_url: &str,
        username: &str,
        password: &str,
        name: Option<&str>,
        initial_capital: Option<f64>,
    ) -> Result<AuthApiResponse, String> {
        let url = format!("{}/api/v1/auth/register", Self::clean_url(server_url));
        let res = self
            .http
            .post(&url)
            .json(&json!({
                "username": username,
                "password": password,
                "name": name,
                "initialCapital": initial_capital.unwrap_or(1000.0)
            }))
            .send()
            .await
            .map_err(|e| format!("Não foi possível ligar ao servidor ({server_url}): {e}"))?;

        let status = res.status();
        let data: AuthApiResponse = res
            .json()
            .await
            .map_err(|e| format!("Resposta inválida do servidor (HTTP {status}): {e}"))?;

        if !status.is_success() || !data.ok || data.token.is_none() {
            return Err(data
                .error
                .unwrap_or_else(|| format!("Erro ao criar conta (HTTP {status})")));
        }
        Ok(data)
    }

    pub async fn fetch_snapshot(
        &self,
        server_url: &str,
        token: &str,
    ) -> Result<Value, CloudRequestError> {
        self.call_authed(server_url, token, reqwest::Method::GET, "/api/v1/snapshot", None)
            .await
    }

    pub async fn post_action(
        &self,
        server_url: &str,
        token: &str,
        endpoint: &str,
        body: Option<Value>,
    ) -> Result<Value, CloudRequestError> {
        self.call_authed(server_url, token, reqwest::Method::POST, endpoint, body)
            .await
    }

    pub async fn get_json(
        &self,
        server_url: &str,
        token: &str,
        endpoint: &str,
    ) -> Result<Value, CloudRequestError> {
        self.call_authed(server_url, token, reqwest::Method::GET, endpoint, None)
            .await
    }

    pub async fn fetch_candles(
        &self,
        server_url: &str,
        token: &str,
        symbol: &str,
        limit: u32,
        timeframe: Option<&str>,
    ) -> Result<Value, CloudRequestError> {
        let url = format!("{}/api/v1/candles", Self::clean_url(server_url));
        let mut params: Vec<(&str, String)> = vec![
            ("symbol", symbol.to_string()),
            ("limit", limit.to_string()),
        ];
        if let Some(tf) = timeframe.map(str::trim).filter(|s| !s.is_empty()) {
            params.push(("timeframe", tf.to_string()));
        }
        let res = self
            .http
            .get(&url)
            .query(&params)
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| CloudRequestError::Other(format!("Sem ligação à Cloud: {e}")))?;
        let status = res.status();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(CloudRequestError::Unauthorized(
                "Sessão expirada ou inválida. Entra novamente.".to_string(),
            ));
        }
        if status.as_u16() == 400 {
            let txt = res.text().await.unwrap_or_default();
            if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                    return Err(CloudRequestError::Domain(msg.to_string()));
                }
            }
            return Err(CloudRequestError::Domain(if txt.trim().is_empty() {
                "Pedido recusado pelo servidor.".to_string()
            } else {
                txt.chars().take(160).collect::<String>()
            }));
        }
        if !status.is_success() {
            let txt = res.text().await.unwrap_or_default();
            return Err(CloudRequestError::Other(format!(
                "Candles HTTP {status}: {}",
                txt.chars().take(120).collect::<String>()
            )));
        }
        res.json::<Value>()
            .await
            .map_err(|e| CloudRequestError::Other(format!("JSON inválido: {e}")))
    }

    pub async fn fetch_csv(&self, server_url: &str, token: &str) -> Result<String, CloudRequestError> {
        let url = format!("{}/api/v1/export.csv", Self::clean_url(server_url));
        let res = self
            .http
            .get(&url)
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| CloudRequestError::Other(format!("Falha de rede: {e}")))?;
        let status = res.status();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(CloudRequestError::Unauthorized(
                "Sessão expirada ou inválida.".to_string(),
            ));
        }
        if status.as_u16() == 400 {
            let txt = res.text().await.unwrap_or_default();
            if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                    return Err(CloudRequestError::Domain(msg.to_string()));
                }
            }
            return Err(CloudRequestError::Domain(if txt.trim().is_empty() {
                "Pedido recusado pelo servidor.".to_string()
            } else {
                txt.chars().take(160).collect::<String>()
            }));
        }
        if !status.is_success() {
            return Err(CloudRequestError::Other(format!("Cloud HTTP {status}")));
        }
        res.text()
            .await
            .map_err(|e| CloudRequestError::Other(format!("Erro ao ler CSV: {e}")))
    }

    pub async fn fetch_backup(&self, server_url: &str, token: &str) -> Result<String, CloudRequestError> {
        let url = format!("{}/api/v1/backup", Self::clean_url(server_url));
        let res = self
            .http
            .get(&url)
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| CloudRequestError::Other(format!("Falha de rede: {e}")))?;
        let status = res.status();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(CloudRequestError::Unauthorized(
                "Sessão expirada ou inválida.".to_string(),
            ));
        }
        if !status.is_success() {
            return Err(CloudRequestError::Other(format!("Cloud HTTP {status}")));
        }
        res.text()
            .await
            .map_err(|e| CloudRequestError::Other(format!("Erro ao ler backup: {e}")))
    }

    pub async fn open_sse_stream(
        &self,
        server_url: &str,
        token: &str,
    ) -> Result<reqwest::Response, CloudRequestError> {
        let url = format!("{}/api/v1/events", Self::clean_url(server_url));
        let res = self
            .sse_http
            .get(&url)
            .header("Accept", "text/event-stream")
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| CloudRequestError::Other(format!("SSE sem ligação: {e}")))?;
        let status = res.status();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(CloudRequestError::Unauthorized(
                "Sessão expirada ou inválida.".to_string(),
            ));
        }
        if !status.is_success() {
            return Err(CloudRequestError::Other(format!("SSE HTTP {status}")));
        }
        Ok(res)
    }

    async fn call_authed(
        &self,
        server_url: &str,
        token: &str,
        method: reqwest::Method,
        endpoint: &str,
        body: Option<Value>,
    ) -> Result<Value, CloudRequestError> {
        let url = format!("{}{}", Self::clean_url(server_url), endpoint);
        let mut req = self.http.request(method, &url).bearer_auth(token);
        if let Some(payload) = body {
            req = req.json(&payload);
        }
        let res = req
            .send()
            .await
            .map_err(|e| CloudRequestError::Other(format!("Sem ligação à Cloud: {e}")))?;
        let status = res.status();
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(CloudRequestError::Unauthorized(
                "Sessão expirada ou inválida. Entra novamente.".to_string(),
            ));
        }
        if status.as_u16() == 400 {
            let txt = res.text().await.unwrap_or_default();
            if let Ok(v) = serde_json::from_str::<Value>(&txt) {
                if let Some(msg) = v.get("error").and_then(|e| e.as_str()) {
                    return Err(CloudRequestError::Domain(msg.to_string()));
                }
            }
            return Err(CloudRequestError::Domain(if txt.trim().is_empty() {
                "Pedido recusado pelo servidor.".to_string()
            } else {
                txt.chars().take(160).collect::<String>()
            }));
        }
        if !status.is_success() {
            let txt = res.text().await.unwrap_or_default();
            return Err(CloudRequestError::Other(format!(
                "Cloud HTTP {status}: {}",
                txt.chars().take(120).collect::<String>()
            )));
        }
        res.json::<Value>()
            .await
            .map_err(|e| CloudRequestError::Other(format!("JSON inválido: {e}")))
    }
}
