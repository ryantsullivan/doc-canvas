//! Files for the page: of the repository, of the brand kits, and pictures that people add.

use super::{Answer, Site, bad, bytes_of, field, json_of, missing, refuse};
use canvas_engine::axum::Json;
use canvas_engine::axum::body::Body;
use canvas_engine::axum::extract::{Path as Asked, Query, State};
use canvas_engine::axum::http::{HeaderValue, StatusCode, header};
use canvas_engine::axum::response::{IntoResponse, Response};
use doc_live::write_file;
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::task::block_in_place;

const MAX_ASSET: usize = 20 * 1024 * 1024;
const PLAIN: &str = "text/plain; charset=utf-8";

fn ending(path: &Path) -> String {
    path.extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase()
}

fn picture_type(ending: &str) -> Option<&'static str> {
    Some(match ending {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        _ => return None,
    })
}

/// The type of a file, by its ending.
pub fn media_type(path: &Path) -> &'static str {
    let ending = ending(path);
    picture_type(&ending).unwrap_or(match &*ending {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "csv" => "text/csv; charset=utf-8",
        "txt" => PLAIN,
        "md" => "text/markdown; charset=utf-8",
        "wasm" => "application/wasm",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    })
}

/// The browser asks each time whether there is a newer one.
fn fresh(media_type: &'static str, body: impl Into<Body>) -> Response {
    let mut response = body.into().into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(media_type));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
}

/// A file of the repository. Only pictures and data keep their type, so that nothing of it runs as a
/// part of the canvas.
pub async fn repository_file(
    State(site): State<Arc<Site>>,
    Asked(path): Asked<String>,
) -> Answer<Response> {
    let file = site.docs.workspace.servable(&path)?.filter(|file| file.is_file());
    let Some(file) = file else { return missing("No such file.") };
    let ending = ending(&file);
    let data = matches!(&*ending, "csv" | "json" | "md" | "txt").then(|| media_type(&file));
    let media_type = picture_type(&ending).or(data).unwrap_or(PLAIN);
    let mut response = fresh(media_type, tokio::fs::read(&file).await?);
    let policy = HeaderValue::from_static(
        "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    );
    response.headers_mut().insert(header::CONTENT_SECURITY_POLICY, policy);
    Ok(response)
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct NewAsset {
    doc: String,
    name: Option<String>,
}

/// Keep a picture beside a document.
pub async fn add_asset(
    State(site): State<Arc<Site>>,
    Query(asset): Query<NewAsset>,
    body: Body,
) -> Answer {
    let workspace = &site.docs.workspace;
    let document = workspace.document(&asset.doc)?;
    let name = asset.name.unwrap_or_else(|| "image.png".into()).to_lowercase();
    let parts = name.rsplit_once('.').filter(|(_, ending)| picture_type(ending).is_some());
    let Some((name, ending)) = parts else {
        let message = "Only images can be added to a document.";
        return refuse(StatusCode::UNSUPPORTED_MEDIA_TYPE, message);
    };
    let is_plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_';
    let words: Vec<_> = name.split(|c| !is_plain(c)).filter(|word| !word.is_empty()).collect();
    let name = words.join("-");
    let name = name.trim_matches('-');
    let name = if name.is_empty() { "image" } else { &name[..name.len().min(60)] };
    let data = bytes_of(body, MAX_ASSET).await?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let file = format!("{name}-{now:x}{:06x}.{ending}", rand::random::<u32>() >> 8);
    let folder = workspace.side_folder(&document);
    let place = folder.join("assets").join(&file);
    // The folder can be a link that leads out of the repository.
    workspace.resolve_real(&workspace.name(&place))?;
    block_in_place(|| write_file(&place, &data))?;
    let folder = folder.file_name().unwrap_or_default().to_string_lossy();
    Ok(Json(json!({ "src": format!("{folder}/assets/{file}") })))
}

pub async fn kits(State(site): State<Arc<Site>>) -> Json<Value> {
    Json(block_in_place(|| site.kits.state()))
}

pub async fn choose_kit(State(site): State<Arc<Site>>, body: Body) -> Answer {
    let body = json_of(body).await?;
    let id: Option<String> = match body.get("active") {
        None | Some(Value::Null) => None,
        Some(_) => match field(&body, "active") {
            Some(id) => Some(id),
            None => return bad("active must be a kit id or null."),
        },
    };
    if !block_in_place(|| site.kits.choose(id.as_deref()))? {
        return missing(format!("No kit named {} is installed.", id.unwrap_or_default()));
    }
    Ok(kits(State(site)).await)
}

/// A file of a brand kit: for how the page looks, and never a script.
pub async fn kit_file(
    State(site): State<Arc<Site>>,
    Asked((id, path)): Asked<(String, String)>,
) -> Answer<Response> {
    if path == "kit.json" {
        return match block_in_place(|| site.kits.manifest(&id)) {
            Some(manifest) => Ok(fresh("application/json; charset=utf-8", manifest)),
            None => missing("No such kit file."),
        };
    }
    let Some(file) = block_in_place(|| site.kits.file(&id, &path)) else {
        return missing("No such kit file.");
    };
    let is_code = matches!(&*ending(&file), "js" | "mjs" | "html");
    let media_type = if is_code { PLAIN } else { media_type(&file) };
    Ok(fresh(media_type, tokio::fs::read(&file).await?))
}
