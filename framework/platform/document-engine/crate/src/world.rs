use std::collections::HashMap;

use typst::diag::{FileError, FileResult};
use typst::foundations::{Bytes, Datetime, Duration};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};

const PROGRAM: &str = include_str!("document.typ");

/// The fonts and images a host registered. They stay loaded between renders.
pub struct Resources {
    library: LazyHash<Library>,
    book: LazyHash<FontBook>,
    fonts: Vec<Font>,
    images: HashMap<String, Bytes>,
}

impl Default for Resources {
    fn default() -> Self {
        Self {
            library: LazyHash::new(Library::default()),
            book: LazyHash::new(FontBook::new()),
            fonts: Vec::new(),
            images: HashMap::new(),
        }
    }
}

impl Resources {
    pub fn add_font(&mut self, data: Vec<u8>) -> bool {
        let Some(font) = Font::new(Bytes::new(data), 0) else { return false };
        self.fonts.push(font);
        self.book = LazyHash::new(FontBook::from_fonts(&self.fonts));
        true
    }

    /// An image by its name in the resolved document, such as `<hash>.png`.
    pub fn add_image(&mut self, name: String, data: Vec<u8>) {
        self.images.insert(name, Bytes::new(data));
    }
}

fn project_file(path: &str) -> FileId {
    let path = VirtualPath::new(path).expect("a fixed path is valid");
    RootedPath::new(VirtualRoot::Project, path).intern()
}

pub struct EngineWorld<'a> {
    resources: &'a Resources,
    main: Source,
    document: Bytes,
}

impl<'a> EngineWorld<'a> {
    pub fn new(resources: &'a Resources, document: Vec<u8>) -> Self {
        Self {
            resources,
            main: Source::new(project_file("/document.typ"), PROGRAM.into()),
            document: Bytes::new(document),
        }
    }
}

impl World for EngineWorld<'_> {
    fn library(&self) -> &LazyHash<Library> {
        &self.resources.library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &self.resources.book
    }

    fn main(&self) -> FileId {
        self.main.id()
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main.id() { Ok(self.main.clone()) } else { Err(FileError::AccessDenied) }
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        if *id.root() != VirtualRoot::Project {
            return Err(FileError::AccessDenied);
        }
        match id.vpath().get_without_slash() {
            "document.json" => Ok(self.document.clone()),
            path => path
                .strip_prefix("images/")
                .and_then(|name| self.resources.images.get(name))
                .cloned()
                .ok_or(FileError::AccessDenied),
        }
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.resources.fonts.get(index).cloned()
    }

    fn today(&self, _: Option<Duration>) -> Option<Datetime> {
        None
    }
}
