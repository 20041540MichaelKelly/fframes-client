//! fframes-wasm — rasterize one SVG frame to straight (non-premultiplied) RGBA8.
//!
//! The browser builds the SVG with `web/src/render/svg-builder.js`; this crate
//! renders it with resvg. Compiled with `+simd128` (see `.cargo/config.toml`).
//! The same crate builds natively, so frames can also be rendered on a server
//! or edge worker — that's the "offload" path.
//!
//! Note: WASM has no system fonts. Text renders only if fonts are loaded into
//! the fontdb via [`Renderer::load_font`]; image-only frames need nothing.

use resvg::{tiny_skia, usvg};
use serde::Deserialize;
use std::sync::Arc;
use wasm_bindgen::prelude::*;

#[derive(Deserialize)]
struct FrameRequest {
    svg: String,
    width: u32,
    height: u32,
}

/// Errors are plain strings so they cross into JS as readable messages.
type Result<T> = std::result::Result<T, String>;

/// Core rendering, independent of wasm-bindgen so it can be unit-tested natively.
pub fn rasterize(svg: &str, width: u32, height: u32, fontdb: Option<Arc<usvg::fontdb::Database>>) -> Result<Vec<u8>> {
    if width == 0 || height == 0 {
        return Err("width and height must be > 0".into());
    }
    let mut opt = usvg::Options::default();
    if let Some(db) = fontdb {
        opt.fontdb = db;
    }
    let tree = usvg::Tree::from_str(svg, &opt).map_err(|e| format!("svg parse: {e}"))?;

    let mut pixmap = tiny_skia::Pixmap::new(width, height).ok_or("pixmap allocation failed")?;
    pixmap.fill(tiny_skia::Color::BLACK);

    // Fit the SVG's own size to the requested output (lets callers render previews at lower res).
    let size = tree.size();
    let transform = tiny_skia::Transform::from_scale(width as f32 / size.width(), height as f32 / size.height());
    resvg::render(&tree, transform, &mut pixmap.as_mut());

    // tiny-skia stores premultiplied alpha; ImageData expects straight alpha.
    let mut out = Vec::with_capacity((width * height * 4) as usize);
    for px in pixmap.pixels() {
        let c = px.demultiply();
        out.extend_from_slice(&[c.red(), c.green(), c.blue(), c.alpha()]);
    }
    Ok(out)
}

/// One-shot API: `render_frame(JSON.stringify({ svg, width, height }))` → RGBA bytes.
#[wasm_bindgen]
pub fn render_frame(request_json: &str) -> std::result::Result<Vec<u8>, JsValue> {
    let req: FrameRequest = serde_json::from_str(request_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    rasterize(&req.svg, req.width, req.height, None).map_err(|e| JsValue::from_str(&e))
}

/// Stateful renderer that keeps a font database across frames.
#[wasm_bindgen]
pub struct Renderer {
    fontdb: Arc<usvg::fontdb::Database>,
}

#[wasm_bindgen]
impl Renderer {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Renderer {
        Renderer { fontdb: Arc::new(usvg::fontdb::Database::new()) }
    }

    /// Register a TTF/OTF font (e.g. fetched by the page) for `<text>` rendering.
    pub fn load_font(&mut self, data: Vec<u8>) {
        Arc::make_mut(&mut self.fontdb).load_font_data(data);
    }

    pub fn render(&self, svg: &str, width: u32, height: u32) -> std::result::Result<Vec<u8>, JsValue> {
        rasterize(svg, width, height, Some(self.fontdb.clone())).map_err(|e| JsValue::from_str(&e))
    }
}

impl Default for Renderer {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_solid_rect() {
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="4" height="2"><rect width="4" height="2" fill="#ff0000"/></svg>"##;
        let px = rasterize(svg, 4, 2, None).unwrap();
        assert_eq!(px.len(), 4 * 2 * 4);
        assert_eq!(&px[0..4], &[255, 0, 0, 255]);
    }

    #[test]
    fn scales_to_requested_size() {
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#00ff00"/></svg>"##;
        let px = rasterize(svg, 10, 10, None).unwrap();
        assert_eq!(px.len(), 400);
        assert_eq!(&px[396..400], &[0, 255, 0, 255]);
    }

    #[test]
    fn rejects_bad_input() {
        assert!(rasterize("not svg", 2, 2, None).is_err());
        assert!(rasterize("<svg xmlns='http://www.w3.org/2000/svg'/>", 0, 2, None).is_err());
    }
}
