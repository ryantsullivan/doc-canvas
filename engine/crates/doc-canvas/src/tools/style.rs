//! The tool that offers the person a rule for how Claude writes.

use super::{Call, Result, answer, failed, refuse};
use canvas_engine::ToolOutput;
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
pub struct OfferRule {
    path: String,
    rule: String,
    why: String,
}

impl Call<'_> {
    pub async fn offer_rule(&self, args: OfferRule) -> Result<ToolOutput> {
        let page = self.page(&args.path).await?;
        match self.canvas.style.offer(&page.path, &args.rule, &args.why).map_err(failed)? {
            Ok(offer) => {
                let text = format!(
                    "Offered on the page. It goes into {} if the person agrees; read_doc says so then.",
                    crate::style::FILE
                );
                Ok(answer(json!({ "path": page.path, "rule": offer.rule }), text))
            }
            Err(why) => refuse(why),
        }
    }
}
