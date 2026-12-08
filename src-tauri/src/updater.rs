use futures_util::StreamExt;
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::AsyncWriteExt;

pub const GITHUB_RELEASES_API: &str =
    "https://api.github.com/repos/radpower/mexc-quant/releases/latest";
pub const GITHUB_RELEASES_URL: &str = "https://github.com/radpower/mexc-quant/releases";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateState {
    pub status: String,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub release_title: Option<String>,
    pub release_notes: Option<String>,
    pub release_url: Option<String>,
    pub asset_name: Option<String>,
    pub download_url: Option<String>,
    pub checksum_url: Option<String>,
    pub asset_size_bytes: u64,
    pub progress_pct: u8,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub error: Option<String>,
    pub checked_at: Option<u64>,
}

impl UpdateState {
    pub fn new(current_version: &str) -> Self {
        Self {
            status: "idle".to_string(),
            current_version: normalize_version(current_version),
            latest_version: None,
            release_title: None,
            release_notes: None,
            release_url: None,
            asset_name: None,
            download_url: None,
            checksum_url: None,
            asset_size_bytes: 0,
            progress_pct: 0,
            downloaded_bytes: 0,
            total_bytes: 0,
            error: None,
            checked_at: None,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct GitHubAsset {
    pub name: Option<String>,
    pub browser_download_url: Option<String>,
    pub size: Option<u64>,
}

#[derive(Debug, Deserialize)]
pub struct GitHubRelease {
    pub tag_name: Option<String>,
    pub name: Option<String>,
    pub body: Option<String>,
    pub html_url: Option<String>,
    pub draft: Option<bool>,
    pub prerelease: Option<bool>,
    pub assets: Option<Vec<GitHubAsset>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedRelease {
    pub latest_version: String,
    pub release_title: String,
    pub release_notes: Option<String>,
    pub release_url: String,
    pub asset_name: String,
    pub download_url: String,
    pub checksum_url: Option<String>,
    pub asset_size_bytes: u64,
    pub has_update: bool,
}

pub fn normalize_version(raw: &str) -> String {
    raw.trim()
        .trim_start_matches(['v', 'V'])
        .split('-')
        .next()
        .unwrap_or("0.0.0")
        .trim()
        .to_string()
}

pub fn is_newer_version(candidate: &str, current: &str) -> bool {
    let Ok(a) = Version::parse(&normalize_version(candidate)) else {
        return false;
    };
    let Ok(b) = Version::parse(&normalize_version(current)) else {
        return false;
    };
    a > b
}

pub fn parse_latest_release(rel: &GitHubRelease, current_version: &str) -> Option<ParsedRelease> {
    if rel.draft.unwrap_or(false) || rel.prerelease.unwrap_or(false) {
        return None;
    }
    let tag = rel.tag_name.as_deref()?;
    let latest_version = normalize_version(tag);
    let assets = rel.assets.as_deref().unwrap_or(&[]);

    let exe_assets: Vec<&GitHubAsset> = assets
        .iter()
        .filter(|a| {
            let n = a.name.as_deref().unwrap_or("").to_lowercase();
            n.ends_with(".exe") && !n.contains("blockmap") && a.browser_download_url.is_some()
        })
        .collect();

    let preferred = exe_assets
        .iter()
        .find(|a| {
            a.name
                .as_deref()
                .unwrap_or("")
                .to_lowercase()
                .contains("mexc-quant-setup")
        })
        .copied()
        .or_else(|| exe_assets.first().copied())?;

    let checksum_url = assets
        .iter()
        .find(|a| {
            a.name.as_deref().unwrap_or("").eq_ignore_ascii_case("SHA256SUMS.txt")
                && a.browser_download_url.is_some()
        })
        .and_then(|a| a.browser_download_url.clone());

    let asset_name = preferred.name.clone()?;
    let download_url = preferred.browser_download_url.clone()?;
    let asset_size_bytes = preferred.size.unwrap_or(0);
    let has_update = is_newer_version(&latest_version, current_version);

    Some(ParsedRelease {
        release_title: rel
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("MEXC Quant v{latest_version}")),
        release_notes: rel
            .body
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        release_url: rel
            .html_url
            .clone()
            .unwrap_or_else(|| GITHUB_RELEASES_URL.to_string()),
        latest_version,
        asset_name,
        download_url,
        checksum_url,
        asset_size_bytes,
        has_update,
    })
}

pub fn parse_sha256_sums(text: &str, target_file_name: &str) -> Option<String> {
    let target = Path::new(target_file_name)
        .file_name()?
        .to_string_lossy()
        .to_lowercase();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(file_part) = parts.next() else {
            continue;
        };
        if hash.len() != 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        let clean_name = file_part.trim_start_matches('*');
        if let Some(base) = Path::new(clean_name).file_name() {
            if base.to_string_lossy().to_lowercase() == target {
                return Some(hash.to_lowercase());
            }
        }
    }
    None
}

pub fn mark_checking(state: &mut UpdateState) {
    state.status = "checking".to_string();
    state.error = None;
    state.progress_pct = 0;
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub async fn check_for_updates(
    current_version: &str,
    silent: bool,
) -> UpdateState {
    let mut state = UpdateState::new(current_version);
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent(format!("MEXC-Quant-Rust/{}", state.current_version))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            state.status = if silent { "idle" } else { "error" }.to_string();
            state.error = if silent { None } else { Some(format!("Erro HTTP client: {e}")) };
            return state;
        }
    };

    let res = client
        .get(GITHUB_RELEASES_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await;

    state.checked_at = Some(now_ms());
    match res {
        Ok(resp) if resp.status().as_u16() == 404 => {
            state.status = if silent { "idle" } else { "up-to-date" }.to_string();
            state
        }
        Ok(resp) if !resp.status().is_success() => {
            state.status = if silent { "idle" } else { "error" }.to_string();
            state.error = if silent {
                None
            } else {
                Some(match resp.status().as_u16() {
                    403 | 429 => "O GitHub limitou temporariamente os pedidos. Tenta novamente dentro de alguns minutos.".to_string(),
                    s => format!("O GitHub respondeu com erro HTTP {s}. Tenta novamente mais tarde."),
                })
            };
            state
        }
        Ok(resp) => match resp.json::<GitHubRelease>().await {
            Ok(rel) => match parse_latest_release(&rel, &state.current_version) {
                Some(parsed) if parsed.has_update => {
                    state.status = "available".to_string();
                    state.latest_version = Some(parsed.latest_version);
                    state.release_title = Some(parsed.release_title);
                    state.release_notes = parsed.release_notes;
                    state.release_url = Some(parsed.release_url);
                    state.asset_name = Some(parsed.asset_name);
                    state.download_url = Some(parsed.download_url);
                    state.checksum_url = parsed.checksum_url;
                    state.asset_size_bytes = parsed.asset_size_bytes;
                    state
                }
                Some(parsed) => {
                    state.status = if silent { "idle" } else { "up-to-date" }.to_string();
                    state.latest_version = Some(parsed.latest_version);
                    state.release_url = Some(parsed.release_url);
                    state
                }
                None => {
                    state.status = if silent { "idle" } else { "up-to-date" }.to_string();
                    state
                }
            },
            Err(e) => {
                state.status = if silent { "idle" } else { "error" }.to_string();
                state.error = if silent {
                    None
                } else {
                    Some(format!("Erro ao ler release do GitHub: {e}"))
                };
                state
            }
        },
        Err(e) => {
            state.status = if silent { "idle" } else { "error" }.to_string();
            state.error = if silent {
                None
            } else {
                Some(format!("Sem ligação ao GitHub — verifica a tua internet ({e})."))
            };
            state
        }
    }
}

pub async fn download_verify_and_prepare<F>(
    cur: &UpdateState,
    mut emit: F,
) -> Result<(PathBuf, UpdateState), String>
where
    F: FnMut(UpdateState),
{
    let download_url = cur
        .download_url
        .clone()
        .ok_or_else(|| "Nenhuma atualização disponível.".to_string())?;
    let asset_name = cur
        .asset_name
        .clone()
        .ok_or_else(|| "Nome do instalador em falta.".to_string())?;
    let safe_name: String = Path::new(&asset_name)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();

    let update_dir = std::env::temp_dir().join("mexc-quant-updates");
    fs::create_dir_all(&update_dir).map_err(|e| format!("Falha ao criar pasta temp: {e}"))?;
    let part_path = update_dir.join(format!("{safe_name}.part"));
    let final_path = update_dir.join(&safe_name);
    let _ = fs::remove_file(&part_path);

    let mut progress_state = cur.clone();
    progress_state.status = "downloading".to_string();
    progress_state.progress_pct = 0;
    progress_state.downloaded_bytes = 0;
    progress_state.total_bytes = cur.asset_size_bytes;
    progress_state.error = None;
    emit(progress_state.clone());

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(600))
        .user_agent(format!("MEXC-Quant-Rust/{}", cur.current_version))
        .build()
        .map_err(|e| format!("Erro HTTP client: {e}"))?;

    let resp = client
        .get(&download_url)
        .send()
        .await
        .map_err(|e| format!("Erro de rede ao descarregar: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Falha ao descarregar (HTTP {})", resp.status()));
    }

    let total_bytes = resp
        .content_length()
        .filter(|&n| n > 0)
        .unwrap_or(cur.asset_size_bytes);
    progress_state.total_bytes = total_bytes;

    let mut file = tokio::fs::File::create(&part_path)
        .await
        .map_err(|e| format!("Falha ao criar ficheiro temporário: {e}"))?;
    let mut hasher = Sha256::new();
    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now();

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| {
            let _ = fs::remove_file(&part_path);
            format!("Ligação interrompida durante o download: {e}")
        })?;
        file.write_all(&chunk).await.map_err(|e| {
            let _ = fs::remove_file(&part_path);
            format!("Erro ao escrever disco: {e}")
        })?;
        hasher.update(&chunk);
        downloaded += chunk.len() as u64;

        if last_emit.elapsed() >= Duration::from_millis(120) {
            last_emit = Instant::now();
            progress_state.downloaded_bytes = downloaded;
            progress_state.progress_pct = if total_bytes > 0 {
                ((downloaded as f64 / total_bytes as f64) * 100.0).min(99.0) as u8
            } else {
                0
            };
            emit(progress_state.clone());
        }
    }
    file.flush()
        .await
        .map_err(|e| format!("Erro ao finalizar ficheiro: {e}"))?;
    drop(file);

    if downloaded < 1_000_000 {
        let _ = fs::remove_file(&part_path);
        return Err("Ficheiro descarregado incompleto ou demasiado pequeno.".to_string());
    }
    if total_bytes > 0 && downloaded != total_bytes {
        let _ = fs::remove_file(&part_path);
        return Err(format!(
            "Tamanho inválido ({downloaded} vs {total_bytes} bytes)."
        ));
    }

    if let Some(checksum_url) = &cur.checksum_url {
        let sum_resp = client
            .get(checksum_url)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| format!("Erro ao verificar SHA-256: {e}"))?;
        if sum_resp.status().is_success() {
            let sums_txt = sum_resp
                .text()
                .await
                .map_err(|e| format!("Erro ao ler SHA256SUMS.txt: {e}"))?;
            if let Some(expected_hash) = parse_sha256_sums(&sums_txt, &safe_name) {
                let actual_hash = hex::encode(hasher.finalize());
                if actual_hash != expected_hash {
                    let _ = fs::remove_file(&part_path);
                    return Err("Assinatura SHA-256 do instalador não confere.".to_string());
                }
            }
        }
    }

    let _ = fs::remove_file(&final_path);
    fs::rename(&part_path, &final_path)
        .map_err(|e| format!("Falha ao preparar instalador final: {e}"))?;

    progress_state.status = "installing".to_string();
    progress_state.progress_pct = 100;
    progress_state.downloaded_bytes = downloaded;
    progress_state.total_bytes = downloaded;
    emit(progress_state.clone());

    Ok((final_path, progress_state))
}


/// Escapes a value for use inside a double-quoted cmd.exe batch string.
pub fn batch_escape(s: &str) -> String {
    s.replace('%', "%%").replace('"', "")
}

/// Fallback locations of the installed executable (default NSIS currentUser install).
/// Tauri v2 NSIS installs the cargo binary name (`mexc-quant.exe`).
pub fn install_exe_candidates() -> Vec<String> {
    vec![
        "%LOCALAPPDATA%\\MEXC Quant\\mexc-quant.exe".to_string(),
        "%LOCALAPPDATA%\\MEXC Quant\\MEXC Quant.exe".to_string(),
        "%LOCALAPPDATA%\\Programs\\MEXC Quant\\mexc-quant.exe".to_string(),
        "%LOCALAPPDATA%\\Programs\\MEXC Quant\\MEXC Quant.exe".to_string(),
    ]
}

/// Install dir to pass to NSIS via /D= (the folder of the running exe), unless it is a dev build.
pub fn install_dir_for(exe: &Path) -> Option<String> {
    let dir = exe.parent()?.to_string_lossy().to_string();
    let low = dir.to_lowercase().replace('/', "\\");
    if low.contains("\\target\\debug") || low.contains("\\target\\release") {
        return None;
    }
    if dir.is_empty() {
        return None;
    }
    Some(dir)
}

/// Builds the CRLF batch script that waits for the PID, installs silently into the
/// current install folder and relaunches the updated executable.
pub fn build_update_script(
    pid: u32,
    installer: &str,
    current_exe: &str,
    install_dir: Option<&str>,
    log_path: &str,
) -> String {
    let inst = batch_escape(installer);
    let cur = batch_escape(current_exe);
    let log = batch_escape(log_path);
    // NSIS: /D= must be the LAST argument and must NOT be quoted (even with spaces).
    let dir_arg = match install_dir {
        Some(d) if !d.trim().is_empty() => format!(" /D={}", batch_escape(d.trim_end_matches('\\'))),
        _ => String::new(),
    };
    let mut lines: Vec<String> = vec![
        "@echo off".into(),
        "setlocal".into(),
        format!("echo [%date% %time%] aguardar PID {pid} > \"{log}\""),
        "for /L %%i in (1,1,40) do (".into(),
        format!("  tasklist /FI \"PID eq {pid}\" 2>nul | findstr /C:\"{pid}\" >nul"),
        "  if errorlevel 1 goto RUN_INSTALL".into(),
        "  ping -n 2 127.0.0.1 >nul".into(),
        ")".into(),
        ":RUN_INSTALL".into(),
        "ping -n 2 127.0.0.1 >nul".into(),
        format!("echo [%date% %time%] instalar{dir_arg} >> \"{log}\""),
        format!("start /wait \"\" \"{inst}\" /S{dir_arg}"),
        "set \"RC=%errorlevel%\"".into(),
        format!("echo [%date% %time%] installer exit=%RC% >> \"{log}\""),
        "if not \"%RC%\"==\"0\" (".into(),
        format!("  start \"\" \"{inst}\""),
        "  exit /b".into(),
        ")".into(),
        "ping -n 3 127.0.0.1 >nul".into(),
        format!("if exist \"{cur}\" ("),
        format!("  start \"\" \"{cur}\""),
        "  goto DONE".into(),
        ")".into(),
    ];
    for cand in install_exe_candidates() {
        lines.push(format!("if exist \"{cand}\" ("));
        lines.push(format!("  start \"\" \"{cand}\""));
        lines.push("  goto DONE".into());
        lines.push(")".into());
    }
    lines.push(":DONE".into());
    lines.push(format!("echo [%date% %time%] concluido >> \"{log}\""));
    lines.push("exit /b 0".into());
    lines.join("\r\n") + "\r\n"
}

/// Spawns a `.cmd` script detached and hidden. Quoting: `cmd /D /C call "path"`.
#[cfg(target_os = "windows")]
pub fn spawn_cmd_script(batch_path: &Path) -> std::io::Result<std::process::Child> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    std::process::Command::new("cmd.exe")
        .raw_arg(format!("/D /C call \"{}\"", batch_path.to_string_lossy()))
        .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
        .spawn()
}

#[cfg(target_os = "windows")]
pub fn spawn_self_update_batch(installer_path: &Path) -> Result<(), String> {
    let current_pid = std::process::id();
    let current_exe = std::env::current_exe()
        .map_err(|e| format!("Não foi possível localizar o executável atual: {e}"))?;

    let update_dir = std::env::temp_dir().join("mexc-quant-updates");
    fs::create_dir_all(&update_dir).map_err(|e| format!("Erro pasta temp: {e}"))?;
    let batch_path = update_dir.join("apply_update.cmd");
    let log_path = update_dir.join("update.log");

    let install_dir = install_dir_for(&current_exe);
    let script = build_update_script(
        current_pid,
        &installer_path.to_string_lossy(),
        &current_exe.to_string_lossy(),
        install_dir.as_deref(),
        &log_path.to_string_lossy(),
    );
    fs::write(&batch_path, script).map_err(|e| format!("Falha ao gravar script de update: {e}"))?;

    spawn_cmd_script(&batch_path)
        .map_err(|e| format!("Falha ao iniciar processo de atualização: {e}"))?;
    Ok(())
}
#[cfg(not(target_os = "windows"))]
pub fn spawn_self_update_batch(_installer_path: &Path) -> Result<(), String> {
    Err("Auto-update suportado apenas em Windows.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_and_release_parsing_work() {
        assert!(is_newer_version("v2.0.0", "1.3.0"));
        assert!(!is_newer_version("v1.3.0", "1.3.0"));
        assert!(!is_newer_version("v1.2.2", "1.3.0"));

        let rel = GitHubRelease {
            tag_name: Some("v2.0.0".to_string()),
            name: Some("MEXC Quant v2.0.0".to_string()),
            body: Some("- Rust native overhaul".to_string()),
            html_url: Some("https://github.com/radpower/mexc-quant/releases/tag/v2.0.0".to_string()),
            draft: Some(false),
            prerelease: Some(false),
            assets: Some(vec![
                GitHubAsset {
                    name: Some("MEXC-Quant-Setup-2.0.0.exe.blockmap".to_string()),
                    browser_download_url: Some("https://example.com/blockmap".to_string()),
                    size: Some(1000),
                },
                GitHubAsset {
                    name: Some("MEXC-Quant-Setup-2.0.0.exe".to_string()),
                    browser_download_url: Some("https://example.com/setup.exe".to_string()),
                    size: Some(12_000_000),
                },
                GitHubAsset {
                    name: Some("SHA256SUMS.txt".to_string()),
                    browser_download_url: Some("https://example.com/SHA256SUMS.txt".to_string()),
                    size: Some(120),
                },
            ]),
        };

        let parsed = parse_latest_release(&rel, "1.3.0").unwrap();
        assert!(parsed.has_update);
        assert_eq!(parsed.asset_name, "MEXC-Quant-Setup-2.0.0.exe");
        assert!(parsed.checksum_url.is_some());

        let same = parse_latest_release(&rel, "2.0.0").unwrap();
        assert!(!same.has_update);
    }

    #[test]
    fn state_transitions_and_script_paths() {
        let mut s = UpdateState::new("v2.0.0");
        assert_eq!(s.status, "idle");
        assert_eq!(s.current_version, "2.0.0");
        mark_checking(&mut s);
        assert_eq!(s.status, "checking");
        assert!(s.error.is_none());

        let c = install_exe_candidates();
        assert_eq!(c[0], "%LOCALAPPDATA%\\MEXC Quant\\mexc-quant.exe");

        let exe = Path::new("D:\\Quantum\\MEXC Quant\\mexc-quant.exe");
        let dir = install_dir_for(exe);
        assert_eq!(dir.as_deref(), Some("D:\\Quantum\\MEXC Quant"));
        assert!(install_dir_for(Path::new("C:\\p\\target\\debug\\mexc-quant.exe")).is_none());

        let script = build_update_script(
            4242,
            "C:\\Users\\a b\\100%\\Setup.exe",
            "D:\\Quantum\\MEXC Quant\\mexc-quant.exe",
            dir.as_deref(),
            "C:\\t\\update.log",
        );
        assert!(script.contains("PID eq 4242"));
        assert!(script.contains("for /L %%i in (1,1,40) do ("));
        assert!(script.contains(
            "start /wait \"\" \"C:\\Users\\a b\\100%%\\Setup.exe\" /S /D=D:\\Quantum\\MEXC Quant\r\n"
        ));
        assert!(script.contains("set \"RC=%errorlevel%\"\r\n"));
        assert!(script.contains("if not \"%RC%\"==\"0\" ("));
        let cur_pos = script.find("start \"\" \"D:\\Quantum\\MEXC Quant\\mexc-quant.exe\"").unwrap();
        let loc_pos = script.find("start \"\" \"%LOCALAPPDATA%").unwrap();
        assert!(cur_pos < loc_pos, "current exe must be relaunched first");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn spawn_cmd_script_really_runs_with_spaces_in_path() {
        let dir = std::env::temp_dir().join(format!("mq upd test {}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let marker = dir.join("marker.txt");
        let batch = dir.join("apply test.cmd");
        fs::write(
            &batch,
            format!("@echo off\r\necho ok > \"{}\"\r\n", marker.to_string_lossy()),
        )
        .unwrap();
        let mut child = spawn_cmd_script(&batch).unwrap();
        let _ = child.wait();
        for _ in 0..50 {
            if marker.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(marker.exists(), "script did not execute");
        let _ = fs::remove_dir_all(&dir);
    }
    #[test]
    fn sha256sums_parser_matches_exact_filename() {
        let h = "b".repeat(64);
        let txt = format!("{h}  MEXC-Quant-Setup-2.0.0.exe\n");
        assert_eq!(
            parse_sha256_sums(&txt, "MEXC-Quant-Setup-2.0.0.exe"),
            Some(h)
        );
        assert_eq!(parse_sha256_sums(&txt, "other.exe"), None);
    }
}