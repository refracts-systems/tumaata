//! Renders a request file natively, for work on the engine itself: `render <request.json> <fonts> <out>`.
use tumaata_document_engine::{RenderRequest, Resources, pdf, preview};
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let request: RenderRequest =
        serde_json::from_slice(&std::fs::read(&args[0]).unwrap()).unwrap();
    let mut resources = Resources::default();
    for entry in std::fs::read_dir(&args[1]).unwrap() {
        resources.add_font(std::fs::read(entry.unwrap().path()).unwrap());
    }
    match preview(&resources, &request) {
        Ok(found) => {
            println!("{} pages", found.pages.len());
            println!("{}", serde_json::to_string(&found.boxes).unwrap());
            println!("{}", serde_json::to_string_pretty(&found.problems).unwrap());
        }
        Err(problems) => println!("{}", serde_json::to_string_pretty(&problems).unwrap()),
    }
    match pdf(&resources, &request) {
        Ok(bytes) => std::fs::write(&args[2], bytes).unwrap(),
        Err(problems) => println!("pdf: {}", serde_json::to_string_pretty(&problems).unwrap()),
    }
}
