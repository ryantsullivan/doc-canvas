//! A second server, on a port of its own, for what runs code that the canvas does not trust: pages of
//! the repository and HTML blocks that a document shows in a frame. Another port is another origin, so
//! nothing here reaches the page, its cookie or its requests.
//!
//! Every answer has a policy that allows no network and gives the page an origin that nothing else has,
//! also when someone opens it on its own. Its addresses start with a token of their own, because a
//! framed page can read its address.

use crate::docs::{Docs, decode};
use crate::page::media_type;
use canvas_engine::Engine;
use canvas_engine::axum::extract::{Query, Request, State};
use canvas_engine::axum::http::{HeaderMap, Method, StatusCode, header};
use canvas_engine::axum::response::{IntoResponse, Response};
use canvas_engine::axum::{Router, body::Body, serve};
use canvas_engine::http::{allowed_hosts, bind, host_allowed};
use doc_live::find_block;
use serde::Deserialize;
use std::path::Path;
use std::sync::{Arc, OnceLock, Weak};

const MAX_FILE: u64 = 20 * 1024 * 1024;

pub struct Frame {
    docs: Arc<Docs>,
    token: String,
    port: OnceLock<u16>,
    /// Names of the machine besides its own, behind which the port can be.
    names: Vec<String>,
    /// Where the port is for the browser, when it is forwarded under another address.
    public: Option<String>,
}

/// The names in the setting for allowed hosts, without their ports.
fn names(prefix: &str) -> Vec<String> {
    let name = |host: String| match host.rsplit_once(':') {
        Some((name, port)) if port.bytes().all(|byte| byte.is_ascii_digit()) => name.to_owned(),
        _ => host,
    };
    allowed_hosts(prefix).into_iter().map(name).collect()
}

/// The origin of an address, such as `https://name:4418`.
fn origin_of(address: &str) -> Option<String> {
    let (scheme, rest) = address.split_once("://")?;
    let host = rest.split(['/', '?', '#']).next().filter(|host| !host.is_empty())?;
    matches!(scheme, "http" | "https").then(|| format!("{scheme}://{host}"))
}

impl Frame {
    pub fn new(docs: Arc<Docs>, prefix: &str) -> Self {
        let token: [u8; 24] = rand::random();
        let public = std::env::var("DOC_CANVAS_FRAME_URL").ok();
        Self {
            docs,
            token: token.iter().map(|byte| format!("{byte:02x}")).collect(),
            port: OnceLock::new(),
            names: names(prefix),
            public: public.as_deref().and_then(origin_of),
        }
    }

    /// Serve until the program ends.
    pub async fn start(self: &Arc<Self>, engine: &Arc<Engine>) -> std::io::Result<()> {
        let port = std::env::var("DOC_CANVAS_FRAME_PORT").ok().and_then(|port| port.parse().ok());
        let listener = bind(port.unwrap_or(0)).await?;
        let _ = self.port.set(listener.local_addr()?.port());
        let state = (self.clone(), Arc::downgrade(engine));
        let router = Router::new().fallback(answer).with_state(state);
        tokio::spawn(serve(listener, router).into_future());
        Ok(())
    }

    pub fn port(&self) -> Option<u16> {
        self.port.get().copied()
    }

    /// Every origin that the page can find it at.
    pub fn origins(&self) -> Vec<String> {
        let Some(port) = self.port() else { return Vec::new() };
        let names = self
            .names
            .iter()
            .flat_map(|name| ["http", "https"].map(|scheme| format!("{scheme}://{name}:{port}")));
        let own = ["127.0.0.1", "localhost"].map(|name| format!("http://{name}:{port}"));
        own.into_iter().chain(names).chain(self.public.clone()).collect()
    }

    /// Where a page finds it, from the headers of its request: at the same name, on this port.
    pub fn address(&self, headers: &HeaderMap) -> Option<String> {
        let port = self.port()?;
        let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
        let origin = self.public.clone().unwrap_or_else(|| {
            let host = header("host").unwrap_or("127.0.0.1");
            let name = match host.rsplit_once(':') {
                Some((name, port)) if port.bytes().all(|byte| byte.is_ascii_digit()) => name,
                _ => host,
            };
            let is_https = header("x-forwarded-proto") == Some("https");
            format!("{}://{name}:{port}", if is_https { "https" } else { "http" })
        });
        Some(format!("{origin}/{}", self.token))
    }

    fn is_allowed(&self, host: &str) -> bool {
        let is_public = self.public.as_deref().and_then(|origin| origin.split_once("://"));
        is_public.is_some_and(|(_, public)| public.eq_ignore_ascii_case(host))
            || self.port().is_some_and(|port| host_allowed(host, port, &self.names))
    }

    /// The policy of every page here. Only the canvas may show one in a frame.
    fn policy(&self, engine: &Engine) -> String {
        let mut ports = engine.ports();
        ports.push(engine.public_page().0);
        ports.sort_unstable();
        ports.dedup();
        let own = ports.iter().flat_map(|port| {
            ["127.0.0.1", "localhost"].map(|name| format!("http://{name}:{port}"))
        });
        let names = self
            .names
            .iter()
            .flat_map(|name| ["http", "https"].map(|scheme| format!("{scheme}://{name}:*")));
        let ancestors: Vec<_> = own.chain(names).collect();
        [
            "default-src 'none'",
            "script-src 'self' 'unsafe-inline'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob:",
            "font-src 'self' data:",
            "media-src 'self' data: blob:",
            "connect-src 'none'",
            "form-action 'none'",
            "base-uri 'self'",
            &format!("frame-ancestors {}", ancestors.join(" ")),
            "sandbox allow-scripts",
        ]
        .join("; ")
    }

    fn block(&self, query: &Block) -> Option<Response> {
        // Only of a document that is open: a page in a frame opens no other.
        let path = self.docs.workspace.document(&query.doc).ok()?;
        let node = self.docs.get(&path)?.node().ok()?;
        let (_, block) = find_block(&node, &query.bid)?;
        let html = block.attrs().text("html");
        let is_html = block.name() == "embed" && !html.is_empty();
        is_html.then(|| {
            ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], html.to_owned()).into_response()
        })
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Block {
    doc: String,
    bid: String,
}

fn plain(status: StatusCode, text: &'static str) -> Response {
    (status, [(header::CONTENT_TYPE, "text/plain; charset=utf-8")], text).into_response()
}

fn missing() -> Response {
    plain(StatusCode::NOT_FOUND, "Not found.")
}

async fn answer(
    State((frame, engine)): State<(Arc<Frame>, Weak<Engine>)>,
    request: Request,
) -> Response {
    let host = request.headers().get(header::HOST).and_then(|host| host.to_str().ok());
    if !host.is_some_and(|host| frame.is_allowed(host)) {
        return plain(StatusCode::MISDIRECTED_REQUEST, "Unknown host.");
    }
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        return plain(StatusCode::METHOD_NOT_ALLOWED, "Read only.");
    }
    let Some(engine) = engine.upgrade() else { return missing() };
    let path = request.uri().path().trim_start_matches('/');
    let Some((token, path)) = path.split_once('/') else { return missing() };
    let differs = token.bytes().zip(frame.token.bytes()).fold(0, |all, (a, b)| all | (a ^ b));
    if token.len() != frame.token.len() || differs != 0 {
        return missing();
    }
    let (kind, rest) = path.split_once('/').unwrap_or((path, ""));
    let rest = decode(rest);
    let mut response = match (kind, rest) {
        ("repo", path) => match frame.docs.workspace.servable(&path) {
            Ok(Some(file)) => file_response(&file).await,
            _ => missing(),
        },
        ("block", path) if path.is_empty() => {
            let block = Query::<Block>::try_from_uri(request.uri()).unwrap_or_default();
            frame.block(&block).unwrap_or_else(missing)
        }
        _ => missing(),
    };
    let headers = response.headers_mut();
    if let Ok(policy) = frame.policy(&engine).parse() {
        headers.insert(header::CONTENT_SECURITY_POLICY, policy);
    } else {
        return missing();
    }
    for (name, value) in [
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::CACHE_CONTROL, "no-cache"),
        // The page in a frame has an origin like no other, so what it loads from here comes from
        // another one. All of it can only be read, and only by who has the token.
        (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
    ] {
        headers.insert(name, header::HeaderValue::from_static(value));
    }
    response
}

async fn file_response(file: &Path) -> Response {
    match tokio::fs::metadata(file).await {
        Ok(about) if about.is_file() && about.len() <= MAX_FILE => {}
        Ok(about) if about.is_file() => {
            return plain(StatusCode::PAYLOAD_TOO_LARGE, "Too large.");
        }
        _ => return missing(),
    }
    match tokio::fs::read(file).await {
        Ok(bytes) => {
            ([(header::CONTENT_TYPE, media_type(file))], Body::from(bytes)).into_response()
        }
        Err(_) => missing(),
    }
}
