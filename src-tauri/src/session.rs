use directories::ProjectDirs;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const DEFAULT_CLOUD_URL: &str = "http://127.0.0.1:8787";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionConfig {
    #[serde(default)]
    pub has_account_on_device: bool,
    #[serde(default = "default_true")]
    pub remember_me: bool,
    #[serde(default = "default_server_url")]
    pub server_url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub saved_token: String,
    #[serde(default)]
    pub minimize_to_tray: bool,
    #[serde(default)]
    pub sound_muted: bool,
}

fn default_true() -> bool {
    true
}

fn default_server_url() -> String {
    DEFAULT_CLOUD_URL.to_string()
}

impl Default for SessionConfig {
    fn default() -> Self {
        Self {
            has_account_on_device: false,
            remember_me: true,
            server_url: DEFAULT_CLOUD_URL.to_string(),
            username: String::new(),
            saved_token: String::new(),
            minimize_to_tray: false,
            sound_muted: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicSessionInfo {
    pub has_account_on_device: bool,
    pub can_create_account: bool,
    pub remember_me: bool,
    pub server_url: String,
    pub username: String,
    pub minimize_to_tray: bool,
    pub sound_muted: bool,
}

impl SessionConfig {
    pub fn to_public(&self) -> PublicSessionInfo {
        PublicSessionInfo {
            has_account_on_device: self.has_account_on_device,
            can_create_account: !self.has_account_on_device,
            remember_me: self.remember_me,
            server_url: self.server_url.clone(),
            username: self.username.clone(),
            minimize_to_tray: self.minimize_to_tray,
            sound_muted: self.sound_muted,
        }
    }
}

pub fn app_data_dir() -> PathBuf {
    if let Some(proj) = ProjectDirs::from("com", "mexcquant", "MEXC Quant") {
        let dir = proj.data_local_dir().to_path_buf();
        let _ = fs::create_dir_all(&dir);
        return dir;
    }
    let fallback = std::env::temp_dir().join("mexc-quant-data");
    let _ = fs::create_dir_all(&fallback);
    fallback
}

pub fn downloads_dir() -> PathBuf {
    if let Some(user_dirs) = directories::UserDirs::new() {
        if let Some(dl) = user_dirs.download_dir() {
            return dl.to_path_buf();
        }
    }
    app_data_dir()
}

pub fn load_session_from(path: &Path) -> SessionConfig {
    match fs::read_to_string(path) {
        Ok(raw) => {
            let clean = raw.trim_start_matches('\u{feff}');
            let mut cfg: SessionConfig = serde_json::from_str(clean).unwrap_or_default();
            if cfg.server_url.trim().is_empty() {
                cfg.server_url = DEFAULT_CLOUD_URL.to_string();
            } else {
                cfg.server_url = cfg.server_url.trim().trim_end_matches('/').to_string();
            }
            if !cfg.remember_me {
                cfg.saved_token.clear();
            }
            cfg
        }
        Err(_) => SessionConfig::default(),
    }
}

pub fn save_session_to(path: &Path, cfg: &SessionConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Falha ao criar pasta de sessão: {e}"))?;
    }
    let mut to_store = cfg.clone();
    if !to_store.remember_me {
        to_store.saved_token.clear();
    }
    let json = serde_json::to_string_pretty(&to_store)
        .map_err(|e| format!("Falha ao serializar sessão: {e}"))?;
    fs::write(path, json).map_err(|e| format!("Falha ao gravar sessão: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_run_allows_create_account_once_then_locks_to_login() {
        let dir = std::env::temp_dir().join(format!("mq-sess-{}", std::process::id()));
        let path = dir.join("session.json");
        let _ = fs::remove_dir_all(&dir);

        let initial = load_session_from(&path);
        assert!(!initial.has_account_on_device);
        assert!(initial.to_public().can_create_account);

        let updated = SessionConfig {
            has_account_on_device: true,
            remember_me: false,
            server_url: DEFAULT_CLOUD_URL.to_string(),
            username: "trader01".to_string(),
            saved_token: "mq_secret".to_string(),
            minimize_to_tray: false,
            sound_muted: false,
        };
        save_session_to(&path, &updated).unwrap();

        let reloaded = load_session_from(&path);
        assert!(reloaded.has_account_on_device);
        assert!(!reloaded.to_public().can_create_account);
        // When remember_me == false, token must NEVER be persisted
        assert!(reloaded.saved_token.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remember_me_true_preserves_saved_token() {
        let dir = std::env::temp_dir().join(format!("mq-rem-{}", std::process::id()));
        let path = dir.join("session.json");
        let _ = fs::remove_dir_all(&dir);

        let cfg = SessionConfig {
            has_account_on_device: true,
            remember_me: true,
            server_url: DEFAULT_CLOUD_URL.to_string(),
            username: "trader02".to_string(),
            saved_token: "mq_token123".to_string(),
            minimize_to_tray: true,
            sound_muted: true,
        };
        save_session_to(&path, &cfg).unwrap();
        let reloaded = load_session_from(&path);
        assert_eq!(reloaded.saved_token, "mq_token123");
        assert_eq!(reloaded.username, "trader02");
        assert!(reloaded.minimize_to_tray);
        assert!(reloaded.sound_muted);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_session_json_without_desktop_prefs_deserializes_cleanly() {
        let dir = std::env::temp_dir().join(format!("mq-leg-{}", std::process::id()));
        let path = dir.join("session.json");
        let _ = fs::create_dir_all(&dir);
        fs::write(
            &path,
            r#"{"hasAccountOnDevice":true,"rememberMe":true,"serverUrl":"http://127.0.0.1:8787","username":"legacy","savedToken":"mq_abc"}"#,
        )
        .unwrap();

        let reloaded = load_session_from(&path);
        assert!(reloaded.has_account_on_device);
        assert!(!reloaded.minimize_to_tray);
        assert!(!reloaded.sound_muted);

        let _ = fs::remove_dir_all(&dir);
    }
}
