mod cloud;
mod session;
mod updater;

use cloud::{CloudClient, CloudRequestError};
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::Value;
use session::{
    app_data_dir, downloads_dir, load_session_from, save_session_to, PublicSessionInfo,
    SessionConfig,
};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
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
    pub sse_connected: bool,
    pub cloud_error: String,
    pub snapshot: Option<Value>,
    pub updater: UpdateState,
}

pub struct AppRuntime {
    pub session_path: PathBuf,
    pub session: SessionConfig,
    pub active_token: Option<String>,
    pub cloud_connected: bool,
    pub sse_connected: bool,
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
            sse_connected: self.sse_connected,
            cloud_error: self.cloud_error.clone(),
            snapshot: self.last_snapshot.clone(),
            updater: self.updater.clone(),
        }
    }
}

fn format_tray_tooltip(snap: Option<&Value>, cloud_connected: bool) -> String {
    let Some(s) = snap else {
        return if cloud_connected {
            "MEXC Quant — Connected".to_string()
        } else {
            "MEXC Quant — Paper Trading 24/7".to_string()
        };
    };
    let stats = s.get("stats");
    let equity = stats
        .and_then(|st| st.get("equity"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let paused = stats
        .and_then(|st| st.get("paused"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let kill = stats
        .and_then(|st| st.get("killSwitch"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let upnl: f64 = s
        .get("openPositionsWithMark")
        .and_then(|arr| arr.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|p| p.get("unrealizedPnl").and_then(|v| v.as_f64()))
                .sum()
        })
        .unwrap_or(0.0);
    let status = if kill {
        "KILL"
    } else if paused {
        "PAUSED"
    } else if !cloud_connected {
        "OFFLINE"
    } else {
        "ACTIVE"
    };
    let sign = if upnl >= 0.0 { "+" } else { "" };
    format!(
        "MEXC Quant · Equity ${:.2} · uPnL {}${:.2} · [{}]",
        equity, sign, upnl, status
    )
}

fn update_tray_tooltip(app: &AppHandle, snap: Option<&Value>, cloud_connected: bool) {
    if let Some(tray) = app.tray_by_id("main-tray") {
        let tip = format_tray_tooltip(snap, cloud_connected);
        let _ = tray.set_tooltip(Some(tip));
    }
}

async fn emit_snapshot_state(app: &AppHandle, state: &Arc<Mutex<AppRuntime>>) {
    let payload = {
        let rt = state.lock().await;
        rt.to_frontend()
    };
    update_tray_tooltip(app, payload.snapshot.as_ref(), payload.cloud_connected);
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
        "partial-close" => "/api/v1/partial-close",
        "open-manual" => "/api/v1/open-manual",
        "pending-orders" => "/api/v1/pending-orders",
        "update-sl-tp" => "/api/v1/update-sl-tp",
        "settings" => "/api/v1/settings",
        "alerts" => "/api/v1/alerts",
        "trade-note" => "/api/v1/trade-note",
        "restore" => "/api/v1/restore",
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
async fn set_desktop_prefs(
    app: AppHandle,
    shared: State<'_, SharedState>,
    minimize_to_tray: Option<bool>,
    sound_muted: Option<bool>,
) -> Result<FrontendAppState, String> {
    {
        let mut rt = shared.runtime.lock().await;
        if let Some(m) = minimize_to_tray {
            rt.session.minimize_to_tray = m;
        }
        if let Some(s) = sound_muted {
            rt.session.sound_muted = s;
        }
        save_session_to(&rt.session_path, &rt.session)?;
    }
    emit_snapshot_state(&app, &shared.runtime).await;
    Ok(shared.runtime.lock().await.to_frontend())
}

#[tauri::command]
async fn bot_export_backup(shared: State<'_, SharedState>) -> Result<Value, String> {
    let (server_url, token, username) = {
        let rt = shared.runtime.lock().await;
        let t = rt
            .active_token
            .clone()
            .ok_or_else(|| "Sessão não autenticada.".to_string())?;
        (rt.session.server_url.clone(), t, rt.session.username.clone())
    };
    let json_text = shared
        .cloud
        .fetch_backup(&server_url, &token)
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
        "MEXC_Quant_Backup_{}_{}.json",
        if safe_user.is_empty() { "profile" } else { &safe_user },
        stamp
    ));
    std::fs::write(&out_path, json_text).map_err(|e| format!("Falha ao guardar backup: {e}"))?;

    Ok(serde_json::json!({
        "ok": true,
        "filePath": out_path.to_string_lossy(),
        "message": format!("Backup guardado em {}", out_path.to_string_lossy())
    }))
}

#[tauri::command]
async fn bot_export_report(shared: State<'_, SharedState>, html: String) -> Result<Value, String> {
    let username = {
        let rt = shared.runtime.lock().await;
        rt.session.username.clone()
    };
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
        "MEXC_Quant_Report_{}_{}.html",
        if safe_user.is_empty() { "profile" } else { &safe_user },
        stamp
    ));
    std::fs::write(&out_path, html).map_err(|e| format!("Falha ao guardar relatório: {e}"))?;
    Ok(serde_json::json!({
        "ok": true,
        "filePath": out_path.to_string_lossy(),
        "message": format!("Relatório HTML guardado em {}", out_path.to_string_lossy())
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
        sse_connected: false,
        cloud_error: String::new(),
        last_snapshot: None,
        updater: UpdateState::new(current_ver),
    }));

    let cloud = CloudClient::new();
    let poll_runtime = Arc::clone(&runtime);
    let poll_cloud = cloud.clone();
    let sse_runtime = Arc::clone(&runtime);
    let sse_cloud = cloud.clone();
    let tray_runtime = Arc::clone(&runtime);
    let tray_cloud = cloud.clone();
    let close_runtime = Arc::clone(&runtime);
    let upd_runtime = Arc::clone(&runtime);

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(SharedState { runtime, cloud })
        .on_window_event(move |window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if let Ok(rt) = close_runtime.try_lock() {
                        if rt.session.minimize_to_tray {
                            api.prevent_close();
                            let _ = window.hide();
                        }
                    }
                }
            }
        })
        .setup(move |app| {
            // Tray icon + rich native menu
            let open_item = MenuItem::with_id(app, "open", "Open Dashboard", true, None::<&str>)?;
            let pos_item = MenuItem::with_id(app, "positions", "Open Positions", true, None::<&str>)?;
            let pause_item = MenuItem::with_id(app, "pause_resume", "Pause / Resume Bot", true, None::<&str>)?;
            let mute_item = MenuItem::with_id(app, "toggle_mute", "Mute / Unmute Sounds", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(app, &[&open_item, &pos_item, &pause_item, &mute_item, &sep, &quit_item])?;

            if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")) {
                let tray_rt = Arc::clone(&tray_runtime);
                let tray_cl = tray_cloud.clone();
                let _ = TrayIconBuilder::with_id("main-tray")
                    .icon(icon)
                    .tooltip("MEXC Quant — Paper Trading 24/7")
                    .menu(&menu)
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            if let Some(w) = tray.app_handle().get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                    })
                    .on_menu_event(move |app, event| match event.id.as_ref() {
                        "open" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                        "positions" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                            let _ = app.emit("nav:tab", "positions");
                        }
                        "pause_resume" => {
                            let app_h = app.clone();
                            let rt_arc = Arc::clone(&tray_rt);
                            let cl = tray_cl.clone();
                            tauri::async_runtime::spawn(async move {
                                let (url, tok_opt, is_paused) = {
                                    let rt = rt_arc.lock().await;
                                    let paused = rt
                                        .last_snapshot
                                        .as_ref()
                                        .and_then(|s| s.get("stats"))
                                        .and_then(|st| st.get("paused"))
                                        .and_then(|v| v.as_bool())
                                        .unwrap_or(false);
                                    (rt.session.server_url.clone(), rt.active_token.clone(), paused)
                                };
                                if let Some(token) = tok_opt {
                                    let ep = if is_paused { "/api/v1/resume" } else { "/api/v1/pause" };
                                    if let Ok(snap) = cl.post_action(&url, &token, ep, None).await {
                                        {
                                            let mut rt = rt_arc.lock().await;
                                            rt.last_snapshot = Some(snap);
                                            rt.cloud_connected = true;
                                            rt.cloud_error.clear();
                                        }
                                        emit_snapshot_state(&app_h, &rt_arc).await;
                                    }
                                }
                            });
                        }
                        "toggle_mute" => {
                            let app_h = app.clone();
                            let rt_arc = Arc::clone(&tray_rt);
                            tauri::async_runtime::spawn(async move {
                                {
                                    let mut rt = rt_arc.lock().await;
                                    rt.session.sound_muted = !rt.session.sound_muted;
                                    let _ = save_session_to(&rt.session_path, &rt.session);
                                }
                                emit_snapshot_state(&app_h, &rt_arc).await;
                            });
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    })
                    .build(app);
            }

            // Background SSE real-time stream listener (automatic reconnect backoff 2s->15s)
            let app_for_sse = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut backoff_secs: u64 = 2;
                loop {
                    let (server_url, token_opt) = {
                        let rt = sse_runtime.lock().await;
                        (rt.session.server_url.clone(), rt.active_token.clone())
                    };
                    let Some(token) = token_opt else {
                        {
                            let mut rt = sse_runtime.lock().await;
                            rt.sse_connected = false;
                        }
                        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                        continue;
                    };

                    match sse_cloud.open_sse_stream(&server_url, &token).await {
                        Ok(resp) => {
                            backoff_secs = 2;
                            {
                                let mut rt = sse_runtime.lock().await;
                                rt.sse_connected = true;
                                rt.cloud_connected = true;
                                rt.cloud_error.clear();
                            }
                            let mut stream = resp.bytes_stream();
                            let mut buf = String::new();
                            while let Some(chunk_res) = stream.next().await {
                                let token_still_matches = {
                                    let rt = sse_runtime.lock().await;
                                    rt.active_token.as_deref() == Some(token.as_str())
                                };
                                if !token_still_matches {
                                    break;
                                }
                                match chunk_res {
                                    Ok(bytes) => {
                                        buf.push_str(&String::from_utf8_lossy(&bytes));
                                        while let Some(idx) = buf.find('\n') {
                                            let line = buf[..idx].trim_end_matches('\r').to_string();
                                            buf.drain(..=idx);
                                            if let Some(json_str) = line.strip_prefix("data: ") {
                                                if let Ok(snap) = serde_json::from_str::<Value>(json_str) {
                                                    {
                                                        let mut rt = sse_runtime.lock().await;
                                                        rt.last_snapshot = Some(snap);
                                                        rt.cloud_connected = true;
                                                        rt.sse_connected = true;
                                                        rt.cloud_error.clear();
                                                    }
                                                    emit_snapshot_state(&app_for_sse, &sse_runtime).await;
                                                }
                                            }
                                        }
                                    }
                                    Err(_) => break,
                                }
                            }
                            {
                                let mut rt = sse_runtime.lock().await;
                                rt.sse_connected = false;
                            }
                        }
                        Err(CloudRequestError::Unauthorized(msg)) => {
                            {
                                let mut rt = sse_runtime.lock().await;
                                rt.sse_connected = false;
                                rt.active_token = None;
                                rt.last_snapshot = None;
                                rt.session.saved_token.clear();
                                rt.cloud_connected = false;
                                rt.cloud_error = msg;
                                let _ = save_session_to(&rt.session_path, &rt.session);
                            }
                            emit_snapshot_state(&app_for_sse, &sse_runtime).await;
                        }
                        Err(_) => {
                            let mut rt = sse_runtime.lock().await;
                            rt.sse_connected = false;
                        }
                    }

                    tokio::time::sleep(std::time::Duration::from_secs(backoff_secs)).await;
                    backoff_secs = (backoff_secs * 2).min(15);
                }
            });

            // Background Cloud fallback poller (15s when SSE active, 3s when SSE disconnected)
            let app_for_poll = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let sleep_secs = {
                        let rt = poll_runtime.lock().await;
                        if rt.sse_connected { 15 } else { 3 }
                    };
                    tokio::time::sleep(std::time::Duration::from_secs(sleep_secs)).await;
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
                                rt.sse_connected = false;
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
            bot_monte_carlo,
            bot_get_correlation,
            bot_auto_optimize_symbols,
            bot_run_backtest,
            bot_compare_strategies,
            bot_preflight_live,
            notify_native,
            open_external_url,
            set_desktop_prefs,
            bot_export_backup,
            bot_export_report
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
