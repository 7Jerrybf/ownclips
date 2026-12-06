// Sharing a recording or clip as a link, without any server of our own: the
// file goes to the user's own Google Drive / OneDrive (OAuth in the browser,
// loopback redirect, PKCE), or anonymously to catbox.moe.
//
// Google and Microsoft need an OAuth app registration (free) whose client id
// is built into the release (OWNCLIPS_GOOGLE_CLIENT_ID, ..._SECRET,
// OWNCLIPS_ONEDRIVE_CLIENT_ID at build time) or typed into the settings.
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Cursor, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::os::windows::process::CommandExt as _;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context as _, Result};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest as _, Sha256};

use crate::config::{self, Config};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    Catbox,
    /// catbox.moe's temporary sibling: files vanish after 72 hours.
    Litterbox,
    Google,
    Onedrive,
}

/// catbox.moe's and litterbox's per-file limits.
const CATBOX_MAX: u64 = 200 * 1024 * 1024;
const LITTERBOX_MAX: u64 = 1024 * 1024 * 1024;
const GOOGLE_SCOPE: &str = "https://www.googleapis.com/auth/drive.file";
const ONEDRIVE_SCOPE: &str = "Files.ReadWrite.AppFolder offline_access";
const GOOGLE_CHUNK: usize = 8 * 1024 * 1024; // multiple of 256 KiB
const ONEDRIVE_CHUNK: usize = 10 * 1024 * 1024; // multiple of 320 KiB
const AUTH_TIMEOUT: Duration = Duration::from_secs(180);
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        // Read error bodies ourselves, and see Google's 308 "resume incomplete" as is.
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .build()
        .into()
}

fn body_text(resp: &mut ureq::http::Response<ureq::Body>) -> String {
    resp.body_mut().read_to_string().unwrap_or_default()
}

/// Fails with the service's own message unless the status is a success.
fn ok(mut resp: ureq::http::Response<ureq::Body>, what: &str) -> Result<ureq::http::Response<ureq::Body>> {
    let status = resp.status().as_u16();
    if (200..300).contains(&status) {
        return Ok(resp);
    }
    let text = body_text(&mut resp);
    bail!("{what}失敗 ({status}): {}", text.chars().take(300).collect::<String>())
}

// ---------- OAuth app credentials ----------

struct Creds {
    id: String,
    secret: String,
}

fn pick(configured: &str, built_in: Option<&str>) -> String {
    let c = configured.trim();
    if c.is_empty() { built_in.unwrap_or("").to_string() } else { c.to_string() }
}

fn creds(provider: Provider, cfg: &Config) -> Result<Creds> {
    let c = match provider {
        Provider::Google => Creds {
            id: pick(&cfg.google_client_id, option_env!("OWNCLIPS_GOOGLE_CLIENT_ID")),
            secret: pick(&cfg.google_client_secret, option_env!("OWNCLIPS_GOOGLE_CLIENT_SECRET")),
        },
        Provider::Onedrive => Creds {
            id: pick(&cfg.onedrive_client_id, option_env!("OWNCLIPS_ONEDRIVE_CLIENT_ID")),
            secret: String::new(),
        },
        Provider::Catbox | Provider::Litterbox => bail!("這個服務不需要登入"),
    };
    if c.id.is_empty() {
        bail!("尚未設定這個服務的 OAuth Client ID,請到「設定 → 分享」填入(做法見 README)");
    }
    Ok(c)
}

/// Whether the provider has what it needs to connect (always true for catbox).
pub fn configured(provider: Provider, cfg: &Config) -> bool {
    matches!(provider, Provider::Catbox | Provider::Litterbox) || creds(provider, cfg).is_ok()
}

// ---------- stored refresh tokens ----------

fn accounts_path() -> Result<std::path::PathBuf> {
    Ok(config::config_dir()?.join("accounts.json"))
}

fn load_accounts() -> HashMap<Provider, String> {
    accounts_path()
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save_accounts(a: &HashMap<Provider, String>) -> Result<()> {
    let dir = config::config_dir()?;
    fs::create_dir_all(&dir)?;
    fs::write(accounts_path()?, serde_json::to_string_pretty(a)?).context("儲存帳號資訊失敗")
}

pub fn is_connected(provider: Provider) -> bool {
    matches!(provider, Provider::Catbox | Provider::Litterbox) || load_accounts().contains_key(&provider)
}

pub fn disconnect(provider: Provider) -> Result<()> {
    let mut a = load_accounts();
    a.remove(&provider);
    save_accounts(&a)
}

// ---------- OAuth: browser sign-in with a loopback redirect + PKCE ----------

fn random_token(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).expect("system random source");
    URL_SAFE_NO_PAD.encode(buf)
}

fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

pub fn open_url(url: &str) -> Result<()> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        bail!("只能開啟網址");
    }
    Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", url])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .context("開啟瀏覽器失敗")
}

/// Query parameters of a request line like "GET /?code=x&state=y HTTP/1.1".
fn parse_query(request_line: &str) -> HashMap<String, String> {
    let target = request_line.split_whitespace().nth(1).unwrap_or("");
    let query = target.split_once('?').map_or("", |(_, q)| q);
    query
        .split('&')
        .filter_map(|kv| {
            let (k, v) = kv.split_once('=')?;
            let v = urlencoding::decode(&v.replace('+', " ")).ok()?.into_owned();
            Some((k.to_string(), v))
        })
        .collect()
}

fn reply(mut stream: TcpStream, ok: bool) {
    let body = if ok {
        "<h2>授權完成</h2><p>可以關閉這個頁面,回到 OwnClips。</p>"
    } else {
        "<h2>授權失敗</h2><p>請回到 OwnClips 再試一次。</p>"
    };
    let html = format!("<!doctype html><meta charset=utf-8><title>OwnClips</title><body style=\"font-family:sans-serif;text-align:center;margin-top:20vh\">{body}");
    let _ = write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
        html.len()
    );
}

/// Waits for the browser to be sent back to the loopback address; returns the code.
fn wait_for_code(listener: &TcpListener, state: &str) -> Result<String> {
    listener.set_nonblocking(true)?;
    let deadline = Instant::now() + AUTH_TIMEOUT;
    while Instant::now() < deadline {
        let (mut stream, _) = match listener.accept() {
            Ok(c) => c,
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            Err(e) => return Err(e.into()),
        };
        stream.set_nonblocking(false)?;
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        let mut buf = [0u8; 4096];
        let n = stream.read(&mut buf).unwrap_or(0);
        let text = String::from_utf8_lossy(&buf[..n]);
        let params = parse_query(text.lines().next().unwrap_or(""));
        if let Some(e) = params.get("error") {
            reply(stream, false);
            bail!("授權被拒絕: {e}");
        }
        match params.get("code") {
            Some(code) if params.get("state").map(String::as_str) == Some(state) => {
                reply(stream, true);
                return Ok(code.clone());
            }
            _ => {
                // favicon and other stray requests
                let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            }
        }
    }
    bail!("等不到授權,請再試一次")
}

fn token_endpoint(provider: Provider) -> &'static str {
    match provider {
        Provider::Google => "https://oauth2.googleapis.com/token",
        _ => "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
    }
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
}

fn token_request(provider: Provider, c: &Creds, mut form: Vec<(&str, String)>) -> Result<TokenResponse> {
    form.push(("client_id", c.id.clone()));
    if !c.secret.is_empty() {
        form.push(("client_secret", c.secret.clone()));
    }
    let pairs: Vec<(&str, &str)> = form.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let resp = agent().post(token_endpoint(provider)).send_form(pairs)?;
    Ok(ok(resp, "取得授權")?.body_mut().read_json()?)
}

/// Signs in through the browser and stores the refresh token.
pub fn connect(provider: Provider, cfg: &Config) -> Result<()> {
    let c = creds(provider, cfg)?;
    let listener = TcpListener::bind("127.0.0.1:0").context("無法開啟本機接收授權的連接埠")?;
    let port = listener.local_addr()?.port();
    let redirect = match provider {
        Provider::Google => format!("http://127.0.0.1:{port}"),
        _ => format!("http://localhost:{port}"),
    };
    let verifier = random_token(48);
    let state = random_token(16);
    let enc = |s: &str| urlencoding::encode(s).into_owned();
    let auth = match provider {
        Provider::Google => format!(
            "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&code_challenge={}&code_challenge_method=S256&state={}&access_type=offline&prompt=consent",
            enc(&c.id), enc(&redirect), enc(GOOGLE_SCOPE), pkce_challenge(&verifier), state
        ),
        _ => format!(
            "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize?client_id={}&redirect_uri={}&response_type=code&scope={}&code_challenge={}&code_challenge_method=S256&state={}&prompt=select_account",
            enc(&c.id), enc(&redirect), enc(ONEDRIVE_SCOPE), pkce_challenge(&verifier), state
        ),
    };
    open_url(&auth)?;
    let code = wait_for_code(&listener, &state)?;
    let tokens = token_request(
        provider,
        &c,
        vec![
            ("grant_type", "authorization_code".into()),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", redirect),
        ],
    )?;
    let refresh = tokens.refresh_token.ok_or_else(|| anyhow!("沒有取得長期授權,請再連結一次"))?;
    let mut a = load_accounts();
    a.insert(provider, refresh);
    save_accounts(&a)
}

fn access_token(provider: Provider, cfg: &Config) -> Result<String> {
    let c = creds(provider, cfg)?;
    let mut accounts = load_accounts();
    let refresh = accounts.get(&provider).cloned().ok_or_else(|| anyhow!("尚未連結帳號"))?;
    let tokens = token_request(
        provider,
        &c,
        vec![("grant_type", "refresh_token".into()), ("refresh_token", refresh)],
    )
    .context("授權已失效,請到設定重新連結")?;
    // Microsoft rotates refresh tokens.
    if let Some(new) = tokens.refresh_token {
        accounts.insert(provider, new);
        let _ = save_accounts(&accounts);
    }
    Ok(tokens.access_token)
}

// ---------- uploading ----------

/// Counts bytes read, reporting them as progress.
struct Counting<'a, R> {
    inner: R,
    done: u64,
    total: u64,
    report: &'a mut dyn FnMut(u64, u64),
}

impl<R: Read> Read for Counting<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.done += n as u64;
        (self.report)(self.done, self.total);
        Ok(n)
    }
}

fn mime_of(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("mkv") => "video/x-matroska",
        Some("mov") => "video/quicktime",
        Some("flv") => "video/x-flv",
        _ => "video/mp4",
    }
}

fn file_name(path: &Path) -> String {
    path.file_name().map_or_else(|| "clip.mp4".into(), |n| n.to_string_lossy().into_owned())
}

/// Uploads `path` and returns its share link. `progress(sent, total)` is
/// called as bytes go out.
pub fn upload(provider: Provider, path: &Path, cfg: &Config, progress: &mut dyn FnMut(u64, u64)) -> Result<String> {
    let total = fs::metadata(path).with_context(|| format!("讀取檔案失敗: {}", path.display()))?.len();
    match provider {
        Provider::Catbox => upload_anonymous(
            "https://catbox.moe/user/api.php",
            "catbox.moe",
            CATBOX_MAX,
            &[("userhash", "")],
            path,
            total,
            progress,
        ),
        Provider::Litterbox => upload_anonymous(
            "https://litterbox.catbox.moe/resources/internals/api.php",
            "litterbox",
            LITTERBOX_MAX,
            &[("time", "72h")],
            path,
            total,
            progress,
        ),
        Provider::Google => upload_google(path, total, &access_token(provider, cfg)?, progress),
        Provider::Onedrive => upload_onedrive(path, total, &access_token(provider, cfg)?, progress),
    }
}

fn multipart_parts(boundary: &str, filename: &str, fields: &[(&str, &str)]) -> (Vec<u8>, Vec<u8>) {
    let safe = filename.replace(['"', '\r', '\n'], "_");
    let mut head = String::new();
    for (name, value) in fields {
        head += &format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n");
    }
    head += &format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"fileToUpload\"; filename=\"{safe}\"\r\n\
         Content-Type: application/octet-stream\r\n\r\n"
    );
    (head.into_bytes(), format!("\r\n--{boundary}--\r\n").into_bytes())
}

/// catbox.moe and litterbox share one API: a multipart POST answered with the file's URL.
fn upload_anonymous(
    endpoint: &str,
    name: &str,
    max: u64,
    extra: &[(&str, &str)],
    path: &Path,
    total: u64,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<String> {
    if total > max {
        bail!("檔案超過 {name} 的 {} MB 上限,請先剪成較短的精華,或改用 Google Drive / OneDrive", max / 1024 / 1024);
    }
    let mut fields = vec![("reqtype", "fileupload")];
    fields.extend_from_slice(extra);
    let boundary = format!("----ownclips{}", random_token(12));
    let (head, tail) = multipart_parts(&boundary, &file_name(path), &fields);
    let length = head.len() as u64 + total + tail.len() as u64;
    let file = Counting { inner: File::open(path)?, done: 0, total, report: progress };
    let mut body = Cursor::new(head).chain(file).chain(Cursor::new(tail));
    let mut resp = agent()
        .post(endpoint)
        .header("Content-Type", format!("multipart/form-data; boundary={boundary}"))
        .header("Content-Length", length.to_string())
        .send(ureq::SendBody::from_reader(&mut body))?;
    let status = resp.status().as_u16();
    let text = body_text(&mut resp).trim().to_string();
    if status == 200 && text.starts_with("https://") {
        Ok(text)
    } else {
        bail!("{name} 上傳失敗 ({status}): {}", text.chars().take(200).collect::<String>())
    }
}

/// Sends the file in `chunk`-sized PUTs to a resumable-upload session and
/// returns the final response's JSON.
fn put_chunks(url: &str, path: &Path, total: u64, chunk: usize, progress: &mut dyn FnMut(u64, u64)) -> Result<Value> {
    let mut file = File::open(path)?;
    let mut offset = 0u64;
    let mut buf = vec![0u8; chunk];
    loop {
        let mut n = 0;
        while n < buf.len() {
            let r = file.read(&mut buf[n..])?;
            if r == 0 {
                break;
            }
            n += r;
        }
        if n == 0 {
            bail!("檔案是空的");
        }
        let range = format!("bytes {}-{}/{}", offset, offset + n as u64 - 1, total);
        let mut resp = agent().put(url).header("Content-Range", range).send(&buf[..n])?;
        let status = resp.status().as_u16();
        offset += n as u64;
        progress(offset, total);
        match status {
            200 | 201 => return Ok(resp.body_mut().read_json().unwrap_or(Value::Null)),
            // Google answers 308, OneDrive 202, until the last chunk is in.
            202 | 308 if offset < total => {}
            _ => {
                let text = body_text(&mut resp);
                bail!("上傳失敗 ({status}): {}", text.chars().take(300).collect::<String>());
            }
        }
    }
}

fn upload_google(path: &Path, total: u64, token: &str, progress: &mut dyn FnMut(u64, u64)) -> Result<String> {
    let resp = agent()
        .post("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable")
        .header("Authorization", format!("Bearer {token}"))
        .header("X-Upload-Content-Type", mime_of(path))
        .header("X-Upload-Content-Length", total.to_string())
        .send_json(json!({ "name": file_name(path) }))?;
    let resp = ok(resp, "建立 Google Drive 上傳")?;
    let session = resp
        .headers()
        .get("location")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| anyhow!("Google Drive 沒有回傳上傳位址"))?
        .to_string();
    let file = put_chunks(&session, path, total, GOOGLE_CHUNK, progress)?;
    let id = file["id"].as_str().ok_or_else(|| anyhow!("Google Drive 沒有回傳檔案 ID"))?;
    let resp = agent()
        .post(format!("https://www.googleapis.com/drive/v3/files/{id}/permissions"))
        .header("Authorization", format!("Bearer {token}"))
        .send_json(json!({ "role": "reader", "type": "anyone" }))?;
    ok(resp, "開放連結檢視")?;
    Ok(format!("https://drive.google.com/file/d/{id}/view"))
}

fn upload_onedrive(path: &Path, total: u64, token: &str, progress: &mut dyn FnMut(u64, u64)) -> Result<String> {
    let name = urlencoding::encode(&file_name(path)).into_owned();
    let resp = agent()
        .post(format!("https://graph.microsoft.com/v1.0/me/drive/special/approot:/{name}:/createUploadSession"))
        .header("Authorization", format!("Bearer {token}"))
        .send_json(json!({ "item": { "@microsoft.graph.conflictBehavior": "rename" } }))?;
    let mut resp = ok(resp, "建立 OneDrive 上傳")?;
    let session: Value = resp.body_mut().read_json()?;
    let url = session["uploadUrl"].as_str().ok_or_else(|| anyhow!("OneDrive 沒有回傳上傳位址"))?;
    // The session URL carries its own authorization; no bearer token on it.
    let item = put_chunks(url, path, total, ONEDRIVE_CHUNK, progress)?;
    let id = item["id"].as_str().ok_or_else(|| anyhow!("OneDrive 沒有回傳檔案 ID"))?;
    let resp = agent()
        .post(format!("https://graph.microsoft.com/v1.0/me/drive/items/{id}/createLink"))
        .header("Authorization", format!("Bearer {token}"))
        .send_json(json!({ "type": "view", "scope": "anonymous" }))?;
    let mut resp = ok(resp, "建立分享連結")?;
    let link: Value = resp.body_mut().read_json()?;
    link["link"]["webUrl"].as_str().map(str::to_string).ok_or_else(|| anyhow!("OneDrive 沒有回傳分享連結"))
}

// ---------- what has been shared ----------

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ShareRecord {
    pub provider: Provider,
    pub url: String,
    /// Unix ms.
    pub at: i64,
}

fn shares_path() -> Result<std::path::PathBuf> {
    Ok(config::config_dir()?.join("shares.json"))
}

fn load_shares() -> HashMap<String, ShareRecord> {
    shares_path()
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

pub fn shared(path: &Path) -> Option<ShareRecord> {
    load_shares().get(&path.to_string_lossy().to_lowercase()).cloned()
}

pub fn record(path: &Path, provider: Provider, url: &str) -> Result<()> {
    let mut all = load_shares();
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64);
    all.insert(path.to_string_lossy().to_lowercase(), ShareRecord { provider, url: url.to_string(), at });
    let dir = config::config_dir()?;
    fs::create_dir_all(&dir)?;
    fs::write(shares_path()?, serde_json::to_string_pretty(&all)?).context("儲存分享紀錄失敗")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_rfc7636_example() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn parses_redirect_query() {
        let q = parse_query("GET /?code=4%2F0Abc&state=xy+z HTTP/1.1");
        assert_eq!(q["code"], "4/0Abc");
        assert_eq!(q["state"], "xy z");
        assert!(parse_query("GET /favicon.ico HTTP/1.1").is_empty());
    }

    #[test]
    fn multipart_body_is_well_formed() {
        let (head, tail) = multipart_parts("B", "a\"b.mp4", &[("time", "72h")]);
        let head = String::from_utf8(head).unwrap();
        assert!(head.contains("name=\"time\"\r\n\r\n72h\r\n"));
        assert!(head.contains("filename=\"a_b.mp4\""));
        assert!(head.ends_with("\r\n\r\n"));
        assert_eq!(tail, b"\r\n--B--\r\n");
    }

    #[test]
    fn built_in_credentials_are_a_fallback() {
        assert_eq!(pick("  mine ", Some("built")), "mine");
        assert_eq!(pick("", Some("built")), "built");
        assert_eq!(pick("", None), "");
    }
}
