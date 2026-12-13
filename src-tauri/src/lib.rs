mod cloud;
mod session;
mod updater;

use cloud::{CloudClient, CloudRequestError};
use serde::Serialize;
use serde_json::Value;
use session::{
    app_data_dir, downloads_dir, load_session_from, save_session_to, PublicSessionInfo,
    SessionConfig,
};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;
use updater::{
    check_for_updates, download_verify_and_prepare, spawn_self_update_batch, UpdateState,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendAppState {
    pub authenticated: bool,
    pub session: PublicSessionInfo,
    pub cloud_connected: bool,
    pub cloud_error: String,
    pub snapshot: Option<Value>,
    pub updater: UpdateState,
}

pub struct AppRuntime {
    pub session_path: PathBuf,
    pub session: SessionConfig,
    pub active_token: Option<String>,
    pub cloud_connected: bool,
    pub cloud_error: String,
    pub last_snapshot: Option<Value>,
    pub updater: UpdateState,
}

pub struct SharedState {
    pub runtime: Arc<Mutex<AppRuntime>>,
    pub cloud: CloudClient,
}

impl AppRuntime {
    fn to_frontend(&self) -> FrontendAppState {
        FrontendAppState {
            authenticated: self.active_token.is_some() && self.last_snapshot.is_some(),
            session: self.session.to_public(),
            cloud_connected: self.cloud_connected,
            cloud_error: self.cloud_error.clone(),
            snapshot: self.last_snapshot.clone(),
            updater: self.updater.clone(),
        }
    }
}

async fn emit_snapshot_state(app: &AppHandle, state: &Arc<Mutex<AppRuntime>>) {
    let payload = state.lock().await.to_frontend();
    let _ = app.emit("bot:update", payload);
}

#[tauri::command]
async fn get_app_state(
    app: AppHandle,
    shared: State<'_, SharedState>,
) -> Result<FrontendAppState, String> {
    let (server_url, token_opt) = {
        let rt = shared.runtime.lock().await;
        (rt.session.server_url.clone(), rt.active_token.clone())
    };

    if let Some(token) = token_opt {
        match shared.cloud.fetch_snapshot(&server_url, &token).await {
            Ok(snap) => {
                let mut rt = shared.runtime.lock().await;
                rt.last_snapshot = Some(snap);
                rt.cloud_connected = true;
                rt.cloud_error.clear();
            }
            Err(CloudRequestError::Unauthorized(msg)) => {
                let mut rt = shared.runtime.lock().await;
                rt.active_token = None;
                rt.last_snapshot = None;
                rt.session.saved_token.clear();
                rt.cloud_connected = false;
                rt.cloud_error = msg;
                let _ = save_session_to(&rt.session_path, &rt.session);
            }
            Err(CloudRequestError::Domain(msg)) | Err(CloudRequestError::Other(msg)) => {
                let mut rt = shared.runtime.lock().await;
                rt.cloud_connected = false;
                rt.cloud_error = msg;
            }
        }
        emit_snapshot_state(&app, &shared.runtime).await;
    }

    Ok(shared.runtime.lock().await.to_frontend())
}

#[tauri::command]
async fn auth_login(
    app: AppHandle,
    shared: State<'_, SharedState>,
    username: String,
    password: String,
    remember_me: bool,
    server_url: Option<String>,
) -> Result<FrontendAppState, String> {
    let target_url = {
        let rt = shared.runtime.lock().await;
        server_url
            .map(|u| u.trim().trim_end_matches('/').to_string())
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| rt.session.server_url.clone())
    };

    let auth = shared
        .cloud
        .login(&target_url, username.trim(), &password)
        .await?;
    let token = auth
        .token
        .ok_or_else(|| "Servidor não devolveu token de sessão.".to_string())?;

    let snap = match auth.snapshot {
        Some(s) => s,
        None => shared
            .cloud
            .fetch_snapshot(&target_url, &token)
            .await
            .map_err(|e| match e {
                CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
            })?,
    };

    {
        let mut rt = shared.runtime.lock().await;
        rt.session.has_account_on_device = true;
        rt.session.remember_me = remember_me;
        rt.session.server_url = target_url;
        rt.session.username = auth.username.unwrap_or_else(|| username.trim().to_lowercase());
        rt.session.saved_token = if remember_me { token.clone() } else { String::new() };
        rt.active_token = Some(token);
        rt.cloud_connected = true;
        rt.cloud_error.clear();
        rt.last_snapshot = Some(snap);
        save_session_to(&rt.session_path, &rt.session)?;
    }

    emit_snapshot_state(&app, &shared.runtime).await;
    Ok(shared.runtime.lock().await.to_frontend())
}

#[tauri::command]
async fn auth_register(
    app: AppHandle,
    shared: State<'_, SharedState>,
    username: String,
    password: String,
    name: Option<String>,
    initial_capital: Option<f64>,
    remember_me: bool,
    server_url: Option<String>,
) -> Result<FrontendAppState, String> {
    {
        let rt = shared.runtime.lock().await;
        if rt.session.has_account_on_device {
            return Err("Já existe uma conta associada a este dispositivo. Faz login normalmente.".to_string());
        }
    }

    let target_url = {
        let rt = shared.runtime.lock().await;
        server_url
            .map(|u| u.trim().trim_end_matches('/').to_string())
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| rt.session.server_url.clone())
    };

    let auth = shared
        .cloud
        .register(
            &target_url,
            username.trim(),
            &password,
            name.as_deref(),
            initial_capital,
        )
        .await?;
    let token = auth
        .token
        .ok_or_else(|| "Servidor não devolveu token de sessão.".to_string())?;

    let snap = match auth.snapshot {
        Some(s) => s,
        None => shared
            .cloud
            .fetch_snapshot(&target_url, &token)
            .await
            .map_err(|e| match e {
                CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
            })?,
    };

    {
        let mut rt = shared.runtime.lock().await;
        rt.session.has_account_on_device = true;
        rt.session.remember_me = remember_me;
        rt.session.server_url = target_url;
        rt.session.username = auth.username.unwrap_or_else(|| username.trim().to_lowercase());
        rt.session.saved_token = if remember_me { token.clone() } else { String::new() };
        rt.active_token = Some(token);
        rt.cloud_connected = true;
        rt.cloud_error.clear();
        rt.last_snapshot = Some(snap);
        save_session_to(&rt.session_path, &rt.session)?;
    }

    emit_snapshot_state(&app, &shared.runtime).await;
    Ok(shared.runtime.lock().await.to_frontend())
}

#[tauri::command]
async fn auth_logout(
    app: AppHandle,
    shared: State<'_, SharedState>,
) -> Result<FrontendAppState, String> {
    {
        let mut rt = shared.runtime.lock().await;
        rt.active_token = None;
        rt.last_snapshot = None;
        rt.cloud_connected = false;
        rt.cloud_error.clear();
        rt.session.remember_me = false;
        rt.session.saved_token.clear();
        save_session_to(&rt.session_path, &rt.session)?;
    }
    emit_snapshot_state(&app, &shared.runtime).await;
    Ok(shared.runtime.lock().await.to_frontend())
}

#[tauri::command]
async fn bot_action(
    app: AppHandle,
    shared: State<'_, SharedState>,
    action: String,
    payload: Option<Value>,
) -> Result<FrontendAppState, String> {
    let endpoint = match action.as_str() {
        "pause" => "/api/v1/pause",
        "resume" => "/api/v1/resume",
        "kill" => "/api/v1/kill",
        "reset" => "/api/v1/reset",
        "cycle" => "/api/v1/cycle",
        "close-position" => "/api/v1/close-position",
        "open-manual" => "/api/v1/open-manual",
        "update-sl-tp" => "/api/v1/update-sl-tp",
        "settings" => "/api/v1/settings",
        "alerts" => "/api/v1/alerts",
        "trade-note" => "/api/v1/trade-note",
        _ => return Err(format!("Unknown action: {action}")),
    };

    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Sessão não autenticada.".to_string())?;
        (rt.session.server_url.clone(), t)
    };

    match shared.cloud.post_action(&server_url, &token, endpoint, payload).await {
        Ok(snap) => {
            let mut rt = shared.runtime.lock().await;
            rt.last_snapshot = Some(snap);
            rt.cloud_connected = true;
            rt.cloud_error.clear();
        }
        Err(CloudRequestError::Unauthorized(msg)) => {
            {
                let mut rt = shared.runtime.lock().await;
                rt.active_token = None;
                rt.last_snapshot = None;
                rt.session.saved_token.clear();
                rt.cloud_connected = false;
                rt.cloud_error = msg.clone();
                let _ = save_session_to(&rt.session_path, &rt.session);
            }
            emit_snapshot_state(&app, &shared.runtime).await;
            return Err(msg);
        }
        Err(CloudRequestError::Domain(msg)) => {
            return Err(msg);
        }
        Err(CloudRequestError::Other(msg)) => {
            {
                let mut rt = shared.runtime.lock().await;
                rt.cloud_connected = false;
                rt.cloud_error = msg.clone();
            }
            emit_snapshot_state(&app, &shared.runtime).await;
            return Err(msg);
        }
    }

    emit_snapshot_state(&app, &shared.runtime).await;
    Ok(shared.runtime.lock().await.to_frontend())
}

#[tauri::command]
async fn bot_export_csv(shared: State<'_, SharedState>) -> Result<Value, String> {
    let (server_url, token, username) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Sessão não autenticada.".to_string())?;
        (rt.session.server_url.clone(), t, rt.session.username.clone())
    };

    let csv = shared
        .cloud
        .fetch_csv(&server_url, &token)
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })?;

    let safe_user: String = username
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    let dl = downloads_dir();
    let _ = std::fs::create_dir_all(&dl);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let out_path = dl.join(format!(
        "MEXC_Quant_{}_{}.csv",
        if safe_user.is_empty() { "trades" } else { &safe_user },
        stamp
    ));
    std::fs::write(&out_path, csv).map_err(|e| format!("Falha ao guardar CSV: {e}"))?;

    Ok(serde_json::json!({
        "ok": true,
        "filePath": out_path.to_string_lossy(),
        "message": format!("CSV guardado em {}", out_path.to_string_lossy())
    }))
}

#[tauri::command]
async fn updater_get_state(shared: State<'_, SharedState>) -> Result<UpdateState, String> {
    Ok(shared.runtime.lock().await.updater.clone())
}

#[tauri::command]
async fn updater_check(
    app: AppHandle,
    shared: State<'_, SharedState>,
) -> Result<UpdateState, String> {
    let current = {
        let mut rt = shared.runtime.lock().await;
        updater::mark_checking(&mut rt.updater);
        let snapshot_upd = rt.updater.clone();
        let _ = app.emit("updater:changed", &snapshot_upd);
        rt.updater.current_version.clone()
    };

    let next = check_for_updates(&current, false).await;
    {
        let mut rt = shared.runtime.lock().await;
        rt.updater = next.clone();
    }
    let _ = app.emit("updater:changed", &next);
    Ok(next)
}

#[tauri::command]
async fn updater_install(
    app: AppHandle,
    shared: State<'_, SharedState>,
) -> Result<Value, String> {
    let cur = {
        let rt = shared.runtime.lock().await;
        if rt.updater.status == "downloading" || rt.updater.status == "installing" {
            return Ok(serde_json::json!({ "ok": false, "message": "Download já está em curso." }));
        }
        rt.updater.clone()
    };

    let cur = if cur.download_url.is_none() || cur.status != "available" {
        let fresh = check_for_updates(&cur.current_version, false).await;
        {
            let mut rt = shared.runtime.lock().await;
            rt.updater = fresh.clone();
        }
        let _ = app.emit("updater:changed", &fresh);
        if fresh.status != "available" || fresh.download_url.is_none() {
            return Ok(serde_json::json!({
                "ok": false,
                "message": "Nenhuma atualização disponível neste momento."
            }));
        }
        fresh
    } else {
        cur
    };

    let app_clone = app.clone();
    let runtime_arc = Arc::clone(&shared.runtime);

    let res = download_verify_and_prepare(&cur, |progress| {
        if let Ok(mut rt) = runtime_arc.try_lock() {
            rt.updater = progress.clone();
        }
        let _ = app_clone.emit("updater:changed", &progress);
    })
    .await;

    match res {
        Ok((installer_path, final_state)) => {
            {
                let mut rt = shared.runtime.lock().await;
                rt.updater = final_state.clone();
            }
            let _ = app.emit("updater:changed", &final_state);

            if let Err(err) = spawn_self_update_batch(&installer_path) {
                let mut rt = shared.runtime.lock().await;
                rt.updater.status = "error".to_string();
                rt.updater.error = Some(err.clone());
                let _ = app.emit("updater:changed", &rt.updater);
                return Ok(serde_json::json!({ "ok": false, "message": err }));
            }

            let exit_app = app.clone();
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(550)).await;
                exit_app.exit(0);
            });

            Ok(serde_json::json!({
                "ok": true,
                "message": "A instalar atualização e a reiniciar automaticamente..."
            }))
        }
        Err(err) => {
            let mut rt = shared.runtime.lock().await;
            rt.updater.status = "error".to_string();
            rt.updater.error = Some(err.clone());
            let _ = app.emit("updater:changed", &rt.updater);
            Ok(serde_json::json!({ "ok": false, "message": err }))
        }
    }
}

#[tauri::command]
async fn bot_get_candles(
    shared: State<'_, SharedState>,
    symbol: String,
    limit: Option<u32>,
    timeframe: Option<String>,
) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    shared
        .cloud
        .fetch_candles(
            &server_url,
            &token,
            &symbol,
            limit.unwrap_or(120).clamp(10, 1000),
            timeframe.as_deref(),
        )
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })
}

#[tauri::command]
async fn bot_get_news(
    shared: State<'_, SharedState>,
    refresh: Option<bool>,
) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    let endpoint = if refresh.unwrap_or(false) {
        "/api/v1/news?refresh=1"
    } else {
        "/api/v1/news"
    };
    shared
        .cloud
        .get_json(&server_url, &token, endpoint)
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })
}

#[tauri::command]
async fn bot_get_desk(
    shared: State<'_, SharedState>,
    symbol: Option<String>,
    server_url: Option<String>,
    token: Option<String>,
) -> Result<Value, String> {
    let (target_url, auth_token) = {
        let rt = shared.runtime.lock().await;
        let url = server_url
            .map(|u| u.trim().trim_end_matches('/').to_string())
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| rt.session.server_url.clone());
        let tok = token
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .or_else(|| rt.active_token.clone())
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (url, tok)
    };
    let endpoint = match symbol
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-')))
    {
        Some(sym) => format!("/api/v1/desk?symbol={sym}"),
        None => "/api/v1/desk".to_string(),
    };
    shared
        .cloud
        .get_json(&target_url, &auth_token, &endpoint)
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })
}

#[tauri::command]
async fn bot_run_backtest(
    shared: State<'_, SharedState>,
    symbol: String,
    strategy_name: String,
    days: u32,
) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    shared
        .cloud
        .post_action(
            &server_url,
            &token,
            "/api/v1/backtest",
            Some(serde_json::json!({
                "symbol": symbol,
                "strategyName": strategy_name,
                "days": days,
            })),
        )
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })
}

#[tauri::command]
async fn bot_compare_strategies(
    shared: State<'_, SharedState>,
    days: Option<u32>,
) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    shared
        .cloud
        .post_action(
            &server_url,
            &token,
            "/api/v1/backtest-compare",
            Some(serde_json::json!({
                "days": days.unwrap_or(30),
            })),
        )
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })
}

#[tauri::command]
async fn bot_get_macro(
    shared: State<'_, SharedState>,
    refresh: Option<bool>,
) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    let endpoint = if refresh.unwrap_or(false) {
        "/api/v1/macro?refresh=1"
    } else {
        "/api/v1/macro"
    };
    shared
        .cloud
        .get_json(&server_url, &token, endpoint)
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })
}

#[tauri::command]
async fn bot_ai_chat(
    shared: State<'_, SharedState>,
    message: String,
    lang: Option<String>,
) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    shared
        .cloud
        .post_action(
            &server_url,
            &token,
            "/api/v1/ai/chat",
            Some(serde_json::json!({
                "message": message,
                "lang": lang,
            })),
        )
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })
}

#[tauri::command]
async fn bot_ai_review(
    shared: State<'_, SharedState>,
    lang: Option<String>,
) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    shared
        .cloud
        .post_action(
            &server_url,
            &token,
            "/api/v1/ai/review",
            Some(serde_json::json!({
                "lang": lang,
            })),
        )
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })
}

#[tauri::command]
async fn bot_ai_clear(shared: State<'_, SharedState>) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    shared
        .cloud
        .post_action(
            &server_url,
            &token,
            "/api/v1/ai/clear",
            Some(serde_json::json!({})),
        )
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })
}

#[tauri::command]
async fn bot_ai_config(
    app: AppHandle,
    shared: State<'_, SharedState>,
    payload: Value,
) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    let resp = shared
        .cloud
        .post_action(&server_url, &token, "/api/v1/ai/config", Some(payload))
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })?;
    let snap_opt = resp
        .get("snapshot")
        .filter(|v| v.is_object())
        .cloned()
        .or_else(|| {
            if resp.get("profile").is_some() || resp.get("equity").is_some() {
                Some(resp.clone())
            } else {
                None
            }
        });
    if let Some(snap) = snap_opt {
        {
            let mut rt = shared.runtime.lock().await;
            rt.last_snapshot = Some(snap);
            rt.cloud_connected = true;
            rt.cloud_error.clear();
        }
        emit_snapshot_state(&app, &shared.runtime).await;
    }
    Ok(resp)
}

#[tauri::command]
async fn bot_monte_carlo(
    shared: State<'_, SharedState>,
    payload: Option<Value>,
) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    shared
        .cloud
        .post_action(
            &server_url,
            &token,
            "/api/v1/monte-carlo",
            Some(payload.unwrap_or_else(|| serde_json::json!({}))),
        )
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })
}

#[tauri::command]
async fn bot_get_correlation(shared: State<'_, SharedState>) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    shared
        .cloud
        .get_json(&server_url, &token, "/api/v1/correlation")
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })
}

#[tauri::command]
async fn bot_auto_optimize_symbols(
    app: AppHandle,
    shared: State<'_, SharedState>,
    days: Option<u32>,
    apply: Option<bool>,
) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    let resp = shared
        .cloud
        .post_action(
            &server_url,
            &token,
            "/api/v1/auto-optimize-symbols",
            Some(serde_json::json!({
                "days": days.unwrap_or(30),
                "apply": apply.unwrap_or(false),
            })),
        )
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })?;
    if let Some(snap) = resp.get("snapshot").filter(|v| v.is_object()).cloned() {
        {
            let mut rt = shared.runtime.lock().await;
            rt.last_snapshot = Some(snap);
            rt.cloud_connected = true;
            rt.cloud_error.clear();
        }
        emit_snapshot_state(&app, &shared.runtime).await;
    }
    Ok(resp)
}

#[tauri::command]
async fn bot_preflight_live(
    shared: State<'_, SharedState>,
    api_key: String,
    api_secret: String,
) -> Result<Value, String> {
    let (server_url, token) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Session not authenticated.".to_string())?;
        (rt.session.server_url.clone(), t)
    };
    shared
        .cloud
        .post_action(
            &server_url,
            &token,
            "/api/v1/preflight-live",
            Some(serde_json::json!({
                "apiKey": api_key,
                "apiSecret": api_secret,
            })),
        )
        .await
        .map_err(|e| match e {
            CloudRequestError::Unauthorized(m) | CloudRequestError::Domain(m) | CloudRequestError::Other(m) => m,
        })
}

#[tauri::command]
async fn notify_native(title: String, body: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const PS: &str = r#"
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$esc = { param($s) [System.Security.SecurityElement]::Escape($s) }
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>" + (& $esc $env:MQ_TITLE) + "</text><text>" + (& $esc $env:MQ_BODY) + "</text></binding></visual></toast>")
$toast = New-Object Windows.UI.Notifications.ToastNotification $xml
$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
"#;
        let title: String = title.chars().take(120).collect();
        let body: String = body.chars().take(400).collect();
        std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", PS])
            .env("MQ_TITLE", title)
            .env("MQ_BODY", body)
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| format!("Falha ao enviar notificação: {e}"))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (title, body);
    }
    Ok(())
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("URL inválido".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd.exe")
            .args(["/C", "start", "", &url])
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| format!("Falha ao abrir link: {e}"))?;
    }
    Ok(())
}

pub fn run() {
    let data_dir = app_data_dir();
    let session_path = data_dir.join("session.json");
    let session = load_session_from(&session_path);
    let active_token = if session.remember_me && !session.saved_token.trim().is_empty() {
        Some(session.saved_token.clone())
    } else {
        None
    };

    let current_ver = env!("CARGO_PKG_VERSION");
    let runtime = Arc::new(Mutex::new(AppRuntime {
        session_path,
        session,
        active_token,
        cloud_connected: false,
        cloud_error: String::new(),
        last_snapshot: None,
        updater: UpdateState::new(current_ver),
    }));

    let cloud = CloudClient::new();
    let poll_runtime = Arc::clone(&runtime);
    let poll_cloud = cloud.clone();
    let upd_runtime = Arc::clone(&runtime);

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(SharedState { runtime, cloud })
        .setup(move |app| {
            // Tray icon + quick reopen / exit menu
            let open_item = MenuItem::with_id(app, "open", "Open Dashboard", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(app, &[&open_item, &sep, &quit_item])?;

            if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")) {
                let _ = TrayIconBuilder::new()
                    .icon(icon)
                    .tooltip("MEXC Quant — Paper Trading 24/7")
                    .menu(&menu)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "open" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    })
                    .build(app);
            }

            // Background Cloud snapshot poller (every 8s when authenticated)
            let app_for_poll = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(8)).await;
                    let (server_url, token_opt) = {
                        let rt = poll_runtime.lock().await;
                        (rt.session.server_url.clone(), rt.active_token.clone())
                    };
                    if let Some(token) = token_opt {
                        match poll_cloud.fetch_snapshot(&server_url, &token).await {
                            Ok(snap) => {
                                let mut rt = poll_runtime.lock().await;
                                rt.last_snapshot = Some(snap);
                                rt.cloud_connected = true;
                                rt.cloud_error.clear();
                            }
                            Err(CloudRequestError::Unauthorized(msg)) => {
                                let mut rt = poll_runtime.lock().await;
                                rt.active_token = None;
                                rt.last_snapshot = None;
                                rt.session.saved_token.clear();
                                rt.cloud_connected = false;
                                rt.cloud_error = msg;
                                let _ = save_session_to(&rt.session_path, &rt.session);
                            }
                            Err(CloudRequestError::Domain(_)) => {}
                            Err(CloudRequestError::Other(msg)) => {
                                let mut rt = poll_runtime.lock().await;
                                rt.cloud_connected = false;
                                rt.cloud_error = msg;
                            }
                        }
                        emit_snapshot_state(&app_for_poll, &poll_runtime).await;
                    }
                }
            });

            // Background Auto-Update check 4s after launch & every 2 hours
            let app_for_upd = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(4)).await;
                loop {
                    let (cur_ver, busy) = {
                        let rt = upd_runtime.lock().await;
                        (
                            rt.updater.current_version.clone(),
                            rt.updater.status == "downloading" || rt.updater.status == "installing",
                        )
                    };
                    if !busy {
                        let next = check_for_updates(&cur_ver, true).await;
                        if next.status == "available" {
                            let mut rt = upd_runtime.lock().await;
                            rt.updater = next.clone();
                            let _ = app_for_upd.emit("updater:changed", &next);
                        }
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(2 * 60 * 60)).await;
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_state,
            auth_login,
            auth_register,
            auth_logout,
            bot_action,
            bot_export_csv,
            updater_get_state,
            updater_check,
            updater_install,
            bot_get_candles,
            bot_get_news,
            bot_get_desk,
            bot_get_macro,
            bot_ai_chat,
            bot_ai_review,
            bot_ai_clear,
            bot_ai_config,
            bot_monte_carlo,
            bot_get_correlation,
            bot_auto_optimize_symbols,
            bot_run_backtest,
            bot_compare_strategies,
            bot_preflight_live,
            notify_native,
            open_external_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
