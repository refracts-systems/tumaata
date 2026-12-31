import { writeFileSync } from "node:fs"

import { squircleStyles } from "./shape.ts"

writeFileSync(new URL("./squircle.css", import.meta.url), squircleStyles())
