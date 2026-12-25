//! The WebAssembly boundary: the host copies bytes in, calls, and reads a length-prefixed answer.

use std::cell::RefCell;

use crate::{Problem, RenderRequest, Resources, pdf, preview};

thread_local! {
    static RESOURCES: RefCell<Resources> = RefCell::new(Resources::default());
}

const OK: u32 = 0;
const REFUSED: u32 = 1;

/// Reserves `length` bytes for the host to fill.
#[unsafe(no_mangle)]
pub extern "C" fn reserve(length: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; length].into_boxed_slice()).cast()
}

/// # Safety
/// `pointer` and `length` must come from one `reserve` call or one answer, and be used once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn release(pointer: *mut u8, length: usize) {
    drop(unsafe { take(pointer, length) });
}

unsafe fn take(pointer: *mut u8, length: usize) -> Vec<u8> {
    unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(pointer, length)) }.into_vec()
}

/// An answer is `[status, length]` as two little-endian u32, then the bytes.
fn answer(status: u32, body: &[u8]) -> *mut u8 {
    let mut bytes = Vec::with_capacity(body.len() + 8);
    bytes.extend(status.to_le_bytes());
    bytes.extend((body.len() as u32).to_le_bytes());
    bytes.extend(body);
    Box::into_raw(bytes.into_boxed_slice()).cast()
}

fn respond(
    request: Vec<u8>,
    run: impl FnOnce(&Resources, &RenderRequest) -> Result<Vec<u8>, Vec<Problem>>,
) -> *mut u8 {
    let result = serde_json::from_slice::<RenderRequest>(&request)
        .map_err(|error| {
            vec![Problem { kind: "engine", node: None, page: None, detail: error.to_string() }]
        })
        .and_then(|request| RESOURCES.with_borrow(|resources| run(resources, &request)));
    match result {
        Ok(bytes) => answer(OK, &bytes),
        Err(problems) => answer(REFUSED, &serde_json::to_vec(&problems).unwrap_or_default()),
    }
}

/// # Safety
/// The bytes must come from `reserve`; this call takes them.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn add_font(pointer: *mut u8, length: usize) -> u32 {
    let data = unsafe { take(pointer, length) };
    RESOURCES.with_borrow_mut(|resources| resources.add_font(data)) as u32
}

/// # Safety
/// Both pairs must come from `reserve`; this call takes them.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn add_image(
    name: *mut u8,
    name_length: usize,
    pointer: *mut u8,
    length: usize,
) {
    let name = String::from_utf8_lossy(&unsafe { take(name, name_length) }).into_owned();
    let data = unsafe { take(pointer, length) };
    RESOURCES.with_borrow_mut(|resources| resources.add_image(name, data));
}

/// # Safety
/// The bytes must come from `reserve`; this call takes them.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn render_preview(pointer: *mut u8, length: usize) -> *mut u8 {
    respond(unsafe { take(pointer, length) }, |resources, request| {
        preview(resources, request).map(|found| serde_json::to_vec(&found).unwrap_or_default())
    })
}

/// # Safety
/// The bytes must come from `reserve`; this call takes them.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn render_pdf(pointer: *mut u8, length: usize) -> *mut u8 {
    respond(unsafe { take(pointer, length) }, pdf)
}
