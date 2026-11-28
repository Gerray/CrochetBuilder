# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); the engine package
(`@crochetbuilder/engine`) follows [Semantic Versioning](https://semver.org/).

## [Unreleased] — engine 3.0.0, upload to TellmeCrochet instead of a link; amigurumi look; embroidery shapes; chain rings; chain spaces; covers

### Breaking

- **The `stitches` mesh style is the amigurumi look.** Every stitch is drawn as plump grains
  of yarn — a V of two legs from its parent to its top, a ridge across its top, wraps on tall
  stitches, a bulb for bobble / puff / popcorn — packed so that neighbouring stitches nearly
  touch, on an opaque body (`MeshData.body`). Sizes follow the stitch width
  (`STITCH_LOOK`), not the yarn diameter. Removed from the public API: `stitchYarnRadius`,
  `STITCH_YARN_SCALE`, `STITCH_YARN_MAX_WIDTH`, the types `YarnArc` and `YarnPost`;
  `stitchYarn(graph, normals, emit, { closing, twoSided })` takes its options as an object
  and emits `YarnGrain` / `YarnLoop`. `MeshOptions.radius` only applies to `tube`.
  `stitchDetail(grains, loops?, budget?)` returns the finest level within the budget, or null.

- **The link to TellmeCrochet is gone.** Removed from the engine's public API:
  `buildTmcImportUrl`, `TMC_IMPORT_URL`, `encodeTmcPayload`, `decodeTmcPayload` and
  `TMC_PAYLOAD_VERSION`. The `tmc1.` payload no longer exists; TellmeCrochet has no web page that
  could take it. `toTellmeCrochetDraft`, `toTmcEnvelope`, `TmcEnvelopeSchema` and the saved file
  stay as they are. The share links (`v1.`) are unchanged.

### Added

- **Faces read from the front.** The Montage view and the PDF image of an assembled toy look
  at it head-on (`FACE_VIEW`, `frameCamera(…, front)`, `ModelViewOptions.viewDirection`), so
  eyes, mouth and cheeks sit in the middle instead of round the side.
- **Parts sit the right way round on heads and small rounds.** The front of a part read from a
  round of fewer than 12 stitches (a magic ring, a closing round) comes from the nearest round
  with 12 or more, so a head sewn onto a gathered body top no longer turns by tens of degrees.
  On a part that hangs upside down (a head started at the crown) patches keep 12 o'clock at the
  top and a snout's front points up. Facing the viewer takes the middle of all eyes, also when
  each eye is a placement of its own.
- **Chain rings and rings sewn shut (format v2).** `Row.ring: true` joins a foundation chain
  into a ring ("12 Lm, zum Ring schließen"): the round after it is closed and works into every
  chain. `finish: "join"` sews the last round onto that ring, closing the part into a torus — a
  doughnut, a wreath. New findings `RING_WITHOUT_CHAIN` (error) and `JOIN_WITHOUT_RING`
  (warning, the part stays open); `canJoinEnds`, `joinRings`, `joinStrip`, `RING_MARKS`;
  `ParseRowResult.ring`. In the assembly a ring stands up with its hole to the viewer. The
  editor has a "zum Ring schließen" chip on chain rows and the finish "An den Anfang genäht
  (Ring)"; the TellmeCrochet hand-off carries both as text. Placements on a ring read like a
  clock face ("unten", "−132° (unten links)", `clockSide`).
- **Pulling a part over another (format v2).** Placement kind `cover`: a helmet or a cap goes
  over its target, its rim round the target between the row and the next, its front towards
  the placement's angle; where it is too small it stretches over the target in 3D
  (`PartInstance.drape`). `placesPart`; new export finding `COVER_NOT_OPEN` (warning). The
  Montage text says "Helm über Kopf stülpen, Rand zwischen Runde 9 und 10", the TellmeCrochet
  hand-off "Kopf: Helm überstülpen, den Rand … rundherum annähen"; the editor switches a
  placement between "annähen" and "überstülpen".
- **Chain spaces: holes in the fabric (format v2).** `StitchOp.skip` on a chain op ("4 Lm,
  4 M überspringen"): the chains count as stitches and the op skips that many stitches of the
  previous row, leaving a hole — eye holes, buttonholes. New finding `INVALID_SKIP` (error);
  `isChainSpace`, `producesOf`, `consumedByStitchOp`, `StitchNode.space`, `checkSkips`. The
  stitch graph leaves the hole open; the row notation renders and reads it ("ch 4, sk 4");
  the editor has an "überspringen" field on chains; the TellmeCrochet hand-off carries such a
  row as text.
- **Details look outwards on every surface.** A placement's normal follows the fabric's own
  outward-wound surface where there is one, so eyes on the inner slope of a ring (or anywhere a
  round's profile runs downwards on the outside) no longer point into the piece.
- **Patches lie on the toy.** An open part much flatter than wide (`isPatch`: a yolk, a face
  patch) is laid onto the surface it is sewn to (`PartInstance.drape`, per-node offsets the
  app adds to the drawn mesh), instead of standing stiff across the curve; its angle 0 points
  up, so eyes and mouth on it sit where a clock face would put them.
- **Embroidery stands upright on discs sewn flat.** On a disc sewn onto a toy (a yolk, a face
  patch) the rounds run the other way round as seen from outside; a mark's frame is now
  turned so that "up" points up in the scene, and a smile there no longer frowns.
- **Placement angles say where they point.** `angleText` adds the side to a single angle —
  "−54° (vorne links)", "90° (rechts)", along a flat row "−45° (links)" — in the Montage list,
  the PDF and the viewer; `roundSide` and `rowSide` are exported (the TellmeCrochet steps
  already used them).
- **Embroidery shapes and thread colours.** A placement may carry `shape` (`dot`, `line`,
  `smile`, `oval`; `EmbroideryShapeSchema`) and `color` (a palette colour id).
  `MarkInstance` gains `shape`, `color`, the surface frame `right` / `up` and, for lines and
  smiles, the thread's `path` on the surface. `validateExport` warns about a placement colour
  missing from the palette (`UNKNOWN_COLOR`). The texts name shape and colour ("Lächeln 14 mm in
  Schwarz …"). The builder's Montage edits both ("Form", "Garn") and draws a smile or line as
  a round thread lying on the stitches, an oval as a flat patch, in the palette colour.
- **`MeshData.body`** (`MeshBody`: positions, normals, indices, `nodeIndex`, `colorIndex`):
  the fabric surface under the stitches, smoothed as `smooth` (default "auto"), moved inwards
  on a closed piece so nothing is see-through; an open flat piece shows its stitches on both
  faces.
  `MeshOptions.body: false` leaves it out; `isFlatPiece(graph)` tells which open pieces show
  both faces. **`MeshData.occlusion`**: light per vertex of the
  stitches (0–1) for renderers without ambient occlusion. `STITCH_LOOK`, `YarnGrain`,
  `YarnGrainKind`, `YarnLoopKind`, `StitchYarnOptions`.
- **A hard vertex budget for the stitches**, per piece: `STITCH_VERTEX_BUDGET` (500,000) or
  `MeshOptions.vertexBudget`. Grains and loops are counted exactly (tall stitches, decreases,
  chains, the gathered pole); the finest detail that fits is used, then a two-sided piece drops
  its back face, then ridges and wraps go, and as a last resort pieces are thinned out evenly.
  `stitchMeshSize(detail, grains, loops)` and `StitchDetail` describe the levels. The builder's
  Montage gives every part a share of one budget (by stitches, copies counted), so the
  assembled toy stays within it too.
- **Builder: a 3D view that looks crocheted.** "Maschen" (the default) shows plump stitches
  on the stuffed piece in a small studio: soft light, a soft contact shadow on the floor,
  a calm background in the app's theme. The 1-cm grid is off by default and stays a switch.
  Colours, row highlight and picking a stitch work as before; a click between two stitches
  picks the stitch there. The PDF image shows the piece alone, without floor and shadow.
- **`tmcPartKeys(doc)`** and `TMC_ASSEMBLY_PART_KEY`: one stable key per entry of `draft.parts`
  (the part's `id`; the generated part "Zusammensetzen" is `assembly`), so the receiver can follow
  a part from one upload to the next. Parts without an id get a position-based key.
- **Builder: "Zu TellmeCrochet hochladen".** Sign in (Google or a 6-digit e-mail code) and upload
  the pattern into your own TellmeCrochet account; uploading again updates the same project. The
  document remembers its project next to the stored copy, never in the export. Only offered when
  the build is configured for it (see CONTRIBUTING). `@supabase/supabase-js` loads only for people
  who sign in. "Für TellmeCrochet speichern (.json)" stays.

### Changed

- **Builder and viewer: two views, "Maschen" and "Fläche".** "Garn", "Punkte" and the
  "Fläche dahinter" switch are gone (the engine styles `tube` and `points` stay); a
  remembered view that no longer exists starts as "Maschen".
- **Builder:** every part gets a stable `id` at its first upload, so moving or renaming a part
  keeps its progress in the app.
- **Viewer:** no TellmeCrochet link any more; "Im Builder bearbeiten" stays. The embed shows the
  model, its parts and the title.
- `originHint` in the envelope is no longer used for any decision: the person says who designed
  the pattern.

### Fixed

- **A patch about as wide as the part it is sewn onto stays on its surface.** A beard on a
  head no longer sinks halfway into it: laying a patch on, only the target's near side counts,
  not its far wall, which such a wide patch also reaches.

## [2.0.0] — joining parts while crocheting

### Breaking

- **Joins between parts** (format version 2, still `schemaVersion: 2`): `StitchOp` gains the
  optional fields `from` and `through` (`JoinRefSchema`: `{ part, copy?, row?, start? }`).
  Strict version-2 readers built for engine 1.x reject stitch ops that have them; consumers of
  the schema need engine 2.0.0. `usesFormatV2` counts them, so a document with joins that says
  `schemaVersion: 1` is rejected.
- New members of exported unions: the finding code `INVALID_JOIN`; the export finding codes
  `JOIN_UNKNOWN_PART`, `JOIN_UNKNOWN_COPY`, `JOIN_UNKNOWN_ROW`, `JOIN_SELF`, `JOIN_CYCLE`,
  `JOIN_OVERFLOW`, `JOIN_OVERLAP`, `JOIN_UNDERFLOW`, `THROUGH_NOT_FLAT`, `JOIN_INTO_GATHERED`, `JOINED_AND_PLACED`
  (`JoinFindingCode`); the assembly finding code `JOINED`; the `TmcTextFeature` `join`; the
  import issue code `JOIN_QUANTITY_RAISED`. Exhaustive `switch`es over these unions have to
  cover them.
- `validate` no longer counts stitches with `from` against the own previous row, and
  `hookSkipOf` ignores them; a row in the middle of a part worked only into another part is
  `CONSUMES_UNDERFLOW`. `RowStitch` gains `join`, `StitchNode` gains `joined`.
- `UNSUPPORTED_JOIN` of the pattern import now means a join that names no part of the pattern
  (or a row that does not read); joins that name one are read. A round split into branches
  in prose ("sc the round in half", "Runde in zwei Hälften teilen") is reported as
  `UNSUPPORTED_JOIN` too.

### Added

- **Joining while crocheting.** `from`: the stitches are worked into the stitches of a row of
  another part (the body around both legs, a stem on a pumpkin, the branches of a split tail);
  `through`: worked into the own row and through the other part's edge, of a round both
  layers ("5 sc with the arm"). `copy` picks the copy of a part ×2 (1-based, default 1), `row`
  the row (default its last stitch row), `start` the first stitch (default: where the previous
  join into that row stopped). `planJoins(doc)` resolves every joined stitch to its places;
  `validateExport` reports unknown parts, copies and rows, self joins, cycles, overflow,
  overlap, stitches left free, `through` without an edge and joined parts that are also sewn
  on. Documented in docs/FORMAT.md, "Joining parts while crocheting".
- **Joint relaxation.** `buildJoinedModels(doc)` relaxes every component of joined part
  copies as one piece (`relaxBodies`: each copy keeps its graph, finish and stuffing, joins
  are links, repulsion works across parts; deterministic), with start poses fitted copy by
  copy and the canonical pose of the component's root (`JoinPlan.roots`: most stitches, ties by
  part id), independent of the order of the parts; components joined in a circle are skipped.
  It hands out the fabric across the joins (`JoinedComponent.bridge`), closed where joined
  stitches meet the row's own ones. `composeAssembly(…, { joined })` draws joined copies in
  their common frame (`PartInstance.joined`): the root is placed like any part (sewn on, it
  carries the others), placements go per copy to copies that are not joined below a root
  (`placeableCopies`), left-over ones are dropped (`droppedPlacements`). `start` on a part ×2
  applies to its first copy; the others continue after it. Single-part
  `buildModel` is unchanged. A body with two legs of about 1,500 stitches relaxes in well under
  a second.
- **Notation:** joins render after their stitch (`18 fM aus Teil Bein 1`, `21 fM aus Teil
  Kürbis (Runde 12)`, `5 fM zusammen mit Teil Arm`, US/UK `from part …`, `together with part
  …`) with `RenderOptions.parts`, and `parseRowText` reads them back with
  `ParseRowContext.parts` — also "18 fM um das erste Bein", "18 sc around leg 1", "5 fM mit dem
  Arm", "4 sc on the arm", "5 sc through both layers of the arm and the body".
  `renderedRows` / `renderedRowLine` take the parts (`joinPartsOf(doc)`).
- **Pattern import:** joins to parts of the pattern are read (see Breaking); "N sc with/on the
  arm" is worked into the arm when N is its whole last round, else through it; left/right
  are copies 1/2; a round around a chain bridge with joins is marked `around`. A join in the
  middle of a part that would leave the own previous round unworked ("12 sc on the head" in a
  body round) stays a hint (`UNSUPPORTED_JOIN`); plain "in" ("6 sc in ring") names no part.
- **Hand-off to TellmeCrochet:** rows with joins become text steps with their full German line
  ("Runde 2: um die Lm-Kette: 18 fM aus Teil Bein 1, 3 fM, 18 fM aus Teil Bein 2, 3 fM (42)"),
  with the stitch each copy starts at (one line per copy when they differ); placements the join
  overrides are no step of "Zusammensetzen".
- **Builder:** the row text reads and shows joins; every stitch has a picker "aus Teil … /
  zusammen mit Teil …" (part, copy, row — default the last one — and first stitch — proposed
  where the join would start in document order and stored explicitly); parts get their ids
  when a join needs one; deleting a part removes the joins to it (one undo step). The Montage
  says when joined parts are shown without their joins (a circle, the budget). Join findings show on the rows,
  the part preview says when a part is joined, and the Montage (and the PDF image) shows the
  joined parts relaxed together. "+ Baustein" offers "Beine verbinden": two legs (a part ×2 or
  two parts) and a bridge length give the chain bridge and the round around both legs.

## [1.0.0] — engine 1.0.0, format version 2, not released separately

### Breaking

- **Format version 2.** `PartContent.schemaVersion` and `BuilderExport.schemaVersion` are
  `1 | 2`; parsers read both, writers write 2. Version 2 is purely additive — every
  version-1 document is a valid version-2 document — but software that only knows version 1
  rejects version-2 documents (the objects are strict). Consumers of the schema need engine
  1.0.0. The builder's file import accepts both versions.
- New members of exported unions: the op kind `group`, the stitch codes `BOBBLE`, `PUFF`,
  `POPCORN`, `PICOT`, the modifiers `FP`, `BP`, the finding codes `EMPTY_GROUP`,
  `INVALID_GROUP`, `INVALID_MODIFIER`, `UNKNOWN_COLOR`, `AROUND_WITHOUT_CHAIN`, `AROUND_ON_ROW` and the
  `TmcTextFeature` `around`. `Row` gains the optional `around`. Exhaustive `switch`es and
  `Record<StitchCode, …>` maps in consuming code have to cover them.
- A document that says `schemaVersion: 1` but uses a version-2 feature is rejected by
  `PartContentSchema` / `BuilderExportSchema` (`usesFormatV2`). `PartContentSchema` and
  `BuilderExportSchema` are refined schemas now (no `.shape` / `.extend`).
- `modifierAllowed` allows `FP` / `BP` only on SC, HDC, DC, TR and DTR; `normalizeModifiers`
  refuses FP together with BP (the same rules as validation).
- Whole-pattern import: `ImportIssueCode` loses `UNSUPPORTED_GROUP` and `UNSUPPORTED_COLOR`
  (both are read now) and gains `COLOR_UNNAMED`, `ASSEMBLY_ANGLE_GUESSED`,
  `AMBIGUOUS_INCREASE`, `DETAIL_UNASSIGNED` and `PLACEMENT_ROUND_UNKNOWN`; `UNSUPPORTED_SPECIAL_STITCH` only covers stitches without a code
  (clusters, bullions, shells …). `ImportedPart.id` and `PatternImport.colors` / `.assembly`
  are new required fields; `ParseRowWarning` gains `increase-ambiguous`.

### Added

- **Colours.** A palette in `overview.colors` (`{ id, name, hex? }`), colour changes per row
  (`Row.color`) and per op (`StitchOp.color`) that hold until the next change.
  `colorsOfStitches` resolves the working colour of every stitch, `nodeColorIndices` the
  palette index of every graph node, and `toMesh(…, { nodeColors })` carries it per vertex
  (`MeshData.colorIndex`) in every mesh style.
- **Stitch groups** (`{ kind: "group", ops }`): all stitches into one stitch — "3 sc in one",
  shells, V-stitches. A group consumes one stitch and produces the sum of its stitches; in the
  stitch graph its stitches share one anchor slot and fan out like an increase's.
- **Special stitches:** `BOBBLE`, `PUFF`, `POPCORN` (one stitch, as tall as a DC, drawn
  standing proud of the fabric) and `PICOT` (a decorative loop that does not shape the
  piece). **Relief stitches:** the modifiers `FP` / `BP` on SC, HDC, DC, TR and DTR.
- **Finish and stuffing per part:** `PartContent.finish` (`open`, `gather`, `flat`) and
  `PartContent.stuffing` (`none`, `light`, `firm`). The relaxation closes a flat finish into a
  straight seam (the two halves of the last round joined stitch by stitch); the surface mesh
  closes it with a strip instead of a pole. `buildModel` applies the part's own finish and
  stuffing and reports the finish it used (`Model.finish`).
- **Assembly:** `BuilderPart.id` and `BuilderExport.assembly` (placements `attach`, `eyes`,
  `embroidery` on a row and angle of a target part). `placementAnchor(graph, rowId, angle)`
  gives the point and outward normal of a placement on a relaxed part.
  `composeAssembly(doc, models)` puts the parts together: a rigid transform per part copy
  (attached parts sewn on with their last row, pointing outwards, mirrored second copy for a
  part ×2 with one placement), safety eyes and embroidery positions, and findings for
  unknown references and cycles. `anchorOfNode(graph, node)` is the inverse of
  `placementAnchor` (row and angle of a stitch) for creating placements by clicking.
- Validation: `INVALID_MODIFIER` (FP/BP on a stitch without a post), `UNKNOWN_COLOR` (with a
  palette), `EMPTY_GROUP` (a group with nothing worked into its stitch), `INVALID_GROUP` (MR,
  DEC, INVDEC or TOG inside a group); `validateExport` checks a whole export — part findings,
  duplicate ids and dangling assembly references. `withCurrentVersion` stamps an export and
  its parts with version 2.
- **Notation:** groups render as `(3 fM) in dieselbe M` / `(3 sc) in same st` and are read
  back; with `RenderOptions.colors` colour changes render as `[Farbe: Weiß] 6 fM` and
  `parseRowText` reads them back (`ParseRowContext.colors` maps names to ids). The parser
  knows `Relief v/h`, `RStbv`, `FPdc`/`BPtr`, "front post dc", and bobble/puff/popcorn/picot
  in German, US and UK spellings. `renderedRows(content, locale, palette)` shows colour
  changes, so do `rendered`, the PDF and the viewer.
- **Builder:** writes version 2 everywhere (new documents, demos, exports, saves; opened
  version-1 documents are upgraded). The export keeps every v2 field (palette, part ids,
  finish, stuffing, assembly). Bobble, puff, popcorn and picot are in the stitch picker,
  relief chips (Relief v/h) show on post stitches, and groups are edited as a card "in
  dieselbe Masche" (like a repeat; "in 1 M" puts a stitch into a group, "Auflösen" takes it
  apart). The 3D preview closes a part as its finish says and relaxes again when finish or
  stuffing change. Importing duplicate row ids renames them and moves the placements that
  point at them; a duplicated part gets no part id of its own.
- **Montage in the builder.** The preview switches between "Teil" and "Montage": all parts
  assembled in 3D (computed in a worker, eyes as glossy spheres) with a placement list in
  words ("Ohr ×2 an Kopf, zwischen Runde 4 und 5, ±45°"). "+ Annähen", "+ Augen" and
  "+ Stickerei" take one click on the target in the 3D view (the round under the pointer
  lights up, Escape cancels); small fields fine-tune round, angle, spacing and size; every
  edit is undoable, deleting a part removes its placements. The PDF lists the assembly and
  shows the assembled toy, the viewer has a "Teil | Montage" switch. The bunny demo comes
  sewn together.
- `ParseRowContext.rowColor`: a leading colour mark (`[Farbe: Weiß] 6 fM`) comes back as the
  row's colour (`result.color`) instead of on the first stitch, so `renderRow` text reads
  back into `Row.color`.
- **Colours in the builder.** A palette strip in the parts bar and a "Farben" section in
  "Material & Hinweise": built-in colour names with one click, own name and colour, rename,
  recolour, choose the start colour, delete (rows that use the colour switch to a replacement
  or lose the change), take the colours over into the yarn of the material list. Every row
  card shows the colour it starts in — emphasised where it changes, muted where it carries
  on — and sets or clears "Farbwechsel ab dieser Runde"; the op editor sets a colour change
  per stitch. The row text shows colour changes with the palette's names and reads them back
  (a name the palette lacks joins it). The 3D preview, the viewer and the PDF image show
  every stitch in its colour (the row highlight blends in, so it stays visible on any
  colour); PDF and viewer list the palette with swatches.
- **Finish and stuffing in the builder:** "Abschluss" (Offen, Zusammengezogen, Flach
  zusammengehäkelt) and "Füllung" (Keine, Leicht, Fest) per part, "Automatisch" showing what
  the engine decides; a large gathered last round offers a flat finish with one click.
- **Pasted patterns in format v2.** `parseRowText` reads several stitches into one stitch as
  groups ("3 sc in next st", "5 dc in same st", "3 fM in 1 M", "(3 dc, ch 2, 3 dc) in next
  st", "3 sc in each st"), taller-stitch increases ("hdc inc", "3 hdc-inc", "2 hStb-Zun"),
  bobble-family stitches with their loops in the name ("5-dc bobble", "Noppe aus 5 Stb",
  "ch-3 picot") and more relief spellings ("Reliefstäbchen vorne", "Relief-Stb h").
  `parsePatternText` gives every part an `id` and reads from the instruction sentences a
  palette (`colors`, with `hex` for common colour names or from "Color A: Gray" in the
  materials) and `Row.color` on the row after a colour change, `finish` and `stuffing` per
  part, and `assembly` placements for safety eyes and sewn-on parts; the sentences stay
  instruction rows. In German text a capitalised noun no longer starts a row ("…, 4 M
  Abstand" stays text). When in doubt the import reports instead of guessing: sentences in an
  assembly section apply only to a part they name, stuffing is read clause by clause and per
  named part, a finish is the last finishing sentence after the last stitch row (closing the
  magic ring or a round, a negated close, a brim folded up and "sew it to …" are told apart),
  placements are matched by round label only, colour choices and stripes, felt, knots and
  "same colour" are no colour changes, and the written count decides "3 hdc inc". Sentences
  over 300 characters are not read for details, so long lines stay fast.
- **Hand-off to TellmeCrochet** (`tellmecrochet.ts`): `toTellmeCrochetDraft(doc)` turns an
  export into a TellmeCrochet draft (format version 1, strict `TmcDraftSchema`) and lists what
  it carried differently (`losses`, summarised in German by `summarizeTmcLosses`). Rows
  with groups, bobble-family stitches, picots or relief stitches, colour changes, finish,
  stuffing, notes, gauge and the assembly (an extra part "Zusammensetzen",
  `describePlacement`) become text steps; nothing is dropped silently. The draft travels in an
  envelope `{ format: "tmc-draft", version: 1, sourceNotation, originHint, draft }`, packed
  like a share payload with the prefix `tmc1.` (`encodeTmcPayload`, `decodeTmcPayload`).
  `renderedRowLine` renders a single row like `renderedRows`. Documented in
  docs/FORMAT.md, "Hand-off to TellmeCrochet".
- **Builder:** "In TellmeCrochet öffnen" (export menu and viewer) carries that envelope and
  first shows briefly what arrives differently, with one click to continue (the focus moves to
  "Weiter zu TellmeCrochet"; Escape or a click elsewhere closes the notice); the new entry
  "Für TellmeCrochet speichern (.json)" saves it as a file. The TellmeCrochet link is made
  apart from the share links: if it fails, only that link is disabled, with a message. The
  envelope's `originHint` is `imported` once the document took in pasted text ("Anleitung
  einfügen"), for documents opened from a file or a link and in the viewer, and
  `self_created` only for "Neu" and demos. It is remembered next to the stored document, not
  in the format; undo and redo restore it, undoing a paste keeps `imported`.
- **Oval starts** (`Row.around: true`, format v2): a round worked around both sides of the
  foundation chain right before it — feet, muzzles, hands, fins. It may work into up to twice
  the chain length; validation reports more as `CONSUMES_OVERFLOW`, fewer than the usual
  2 × length − 2 × skip − 1 (the chains next to the hook skipped on both sides — 1 for sc, 2
  for hdc/dc, 3 for tr, `hookSkipOf` — and one group around the far end) as
  `CONSUMES_UNDERFLOW`, the new finding `AROUND_WITHOUT_CHAIN` when no chain comes before it
  and `AROUND_ON_ROW` on a row that turns (both are then built as plain rows); copies made by
  duplicating or "×N" are plain rounds. In the stitch graph the round walks the chain
  out and back, both sides attached to it, closed at its start; its surface is closed across
  the chain. The relaxation treats a chain plus such a round as a closed start (gathered and
  stuffed when it is decreased at the end), keeps the oval rounds out of the circular start-up
  stabiliser, and the pose lays the chain along X. New helpers `isChainRow`,
  `aroundCapacity`, `worksAroundChain`, `anchorsAvailable`; `GraphRow.around`. Documented in
  docs/FORMAT.md, "Rounds around a foundation chain".
- **Oval starts in text:** rows render with a leading `um die Lm-Kette:` / `around the chain:`
  (`AROUND_MARKS`), and `parseRowText` reads it back as `result.around` (also "um die Kette
  herum:", "working around the chain:"). The whole-pattern import reads oval starts ("working
  on the other side of the chain", "on the opposite side", "on the back of the chain",
  "crochet around the ch", "unroll" right after a chain, "auf der anderen Seite der
  Luftmaschenkette weiter", "um die Kette herum"), also when the second half is on a line of
  its own, and its own export ("around the chain: …") reads back in every locale. "Unroll" and
  "the back of the chain" count only when the round works more places than the chain has;
  otherwise "unroll" turns the work. `UNSUPPORTED_FOUNDATION_OVAL` remains for ovals after a
  chain whose stitches do not read; without a chain, "on the other side" raises none. "Ab der
  2. Lm" is no longer split as a round label "2.". The
  TellmeCrochet hand-off sends such rounds as text steps (`TmcTextFeature` `around`).
- **Oval starts in the builder:** a chip "um die Kette herum" on a round after a chain, the
  snippet "Ovaler Anfang" (chain, the round around it, increase rounds with three increases
  at each end), and after a chain worked in rounds the Enter suggestion is that round.


### Changed

- `buildTmcImportUrl` and `TMC_IMPORT_URL` moved to `tellmecrochet.ts`; the link carries a
  `tmc1.` payload (a `v1.` share payload is refused) instead of the builder export.

### Fixed

- Documentation no longer claims that TellmeCrochet re-exports the engine schema, reads
  `pattern.overview.gauge` or already imports builder links.

## [0.2.0] — not released separately

### Added

- **Patterns with several parts in the builder** (head, body, arms ×2 …). A parts bar above
  the rows shows every part with its quantity, stitch count and validation light; parts are
  added ("+ Teil"), renamed in place, duplicated (fresh row ids, "(Kopie)"), moved and
  deleted (undoable). Alt+↑/↓ switches parts; the 3D view, stats and findings follow the
  shown part, and the total over all parts × quantity is shown. Saved documents keep all
  parts (older saves load unchanged). The PDF starts with a parts overview and has one
  section per part; the viewer gets part tabs. New demo "Hase (einfach)". The canonical
  format is unchanged.
- **"Anleitung einfügen" in the builder.** Paste a whole pattern (from a PDF or a web page)
  — via the top bar, the offer in an empty pattern, or Ctrl+V outside a text field — and see
  a live preview next to the text: notation (Deutsch / US / UK, a doubtful detection must be
  confirmed), parts with editable name and quantity, every round as it will appear
  ("Runde 5–8: 24 fM (24)") with a status, Soll/Ist for wrong stitch counts and a German
  message per import finding, a summary and a "nur Problemstellen" filter. A click on a line
  marks its source line in the text, so it can be fixed in place. "Als neue Anleitung
  übernehmen" replaces the pattern (title from the text), "Teile hinzufügen" appends the
  parts; both are one undo step, keep the part limits and can put materials and
  abbreviations into the pattern notes. Text that stayed unread becomes an instruction row
  labelled „Nicht gelesen“ / „Nicht unterstützt“ with the original text. The preview is
  computed in a Web Worker, so large pastes do not block typing.
- **Whole-pattern import.** `parsePatternText(text, { locale?, makeId? })` reads a pattern
  pasted from a PDF or web page into parts (name, quantity) and rows: part headers
  ("Ears (make 2)", "Kopf", "2 Ohren"), round labels anywhere in a line ("R1:", "Rnd 8 – 9",
  "6-8.", "R18+R19", "2-3 rnd.", "5.7 sc"), one row per round of a range, instruction rows
  between rounds, and a separate `preamble` (materials, abbreviations, intro). What the
  format cannot represent yet becomes an instruction row with an issue (`UNSUPPORTED_GROUP`,
  `UNSUPPORTED_SPECIAL_STITCH`, `UNSUPPORTED_JOIN`, `UNSUPPORTED_CHAIN_SPACE`,
  `UNSUPPORTED_FOUNDATION_OVAL`, `UNSUPPORTED_COLOR`, `UNREADABLE`, …). Declared stitch counts
  are kept, so `validate` reports the author's mistakes. No format change.
- `detectNotationLocale(text)`: German, US or UK terms, with a confidence.
- `parseRowText(text, locale, { previousCount })` reads what real patterns write in a
  lenient second pass: counts after the stitch ("inc x 6", "sc 2"), "repeat 6 times",
  "*…* 6 times", to the end of the round ("sc around", "(…)*", "Zun in jede M" — with the
  previous row's count), magic ring starts ("6 sc in MR", "MR 6"), every stitch-count form
  ("= 18", "[18]", "– 18", "(18 sts)"), row-level "BLO:" / "nur hinteres Maschenglied" and
  "sl-st". New error codes `needs-context` and `fill-mismatch`; the result may carry
  `rounds` ("(4 rounds)") and `warnings` where the written count decided between two
  readings ("sc, inc x6 (18)", "rep from * 5 times"). When in doubt the row fails rather than
  being misread ("6 inc 12", "2 hdc in next st").
- **Yarn thickness in mm.** The gauge accepts an optional `yarnDiameterMm` (0 < x ≤ 30).
  Without a swatch it sets the stitch size — interpolated over the yarn weight table and
  scaled by the hook — and wins over the yarn weight. It is always the rendered yarn
  thickness, also with a swatch. See [`docs/FORMAT.md`](docs/FORMAT.md#gauge).
- Builder: a "Garndicke" field (mm) next to the yarn weight, typical thicknesses in the yarn
  weight list, and a hint which inputs drive the size. PDF and viewer list the thickness.
- **Stitch-level 3D model.** New mesh style `toMesh(graph, "stitches")`: every stitch is a
  yarn loop with its V top, posts and wraps; increases, decreases, chains and the magic ring
  have their own shapes. It is the default "Maschen" view in the builder, the viewer and
  the PDF image.
- `flatIncreasesPerRound(gauge, code)`: the increases per round that make a circle lie
  flat (2π · stitch height / width). The builder shows it next to the swatch fields
  ("Flacher Kreis in fM: ca. 8 Zunahmen pro Runde").
- Share links are documented in [`docs/FORMAT.md`](docs/FORMAT.md#share-links);
  `ShareDecodeError` gains the code `unsupported` (browser without deflate-raw streams).
- `toMesh` options `smooth` (surface: 0–2 subdivision steps or `"auto"`, which keeps the
  stitch vertices and rounds the fabric off) and `closed` (override of `isClosedPiece`, as
  for `relax`).

### Fixed

- Flat increase discs (and the start of every ball) no longer warp into a saddle ("potato
  chip"): the yarn's step from one round into the next no longer acts as a stiff spring, and
  the first round is never pulled tighter than its own polygon.
- Closed pieces are closed at the top in every mesh style: the surface fans the last round
  to a closing pole (watertight, like the magic ring at the start), the stitch lattice
  gathers the last round's front loops into a cinched ring, the tube runs on to the pole.
  Surface normals are angle-weighted.

- Share links: decompression is streamed in small slices so the 2 MiB cap holds in
  browsers; links are limited to 256 Ki characters; deeply nested payloads are rejected
  as `invalid` instead of overflowing the stack.
- PDF: long words without spaces wrap in linear time; decomposed umlauts and ligatures
  survive the WinAnsi conversion.

### Changed

- Default stitches without a swatch are square (rows per 10 cm = stitches per 10 cm, was
  about 1.05 ×). Six increases per round now lie flat with a small margin instead of right
  at the ruffling point. Pieces without a swatch come out about 5 % taller.
- Engine version 0.2.0. Parsers older than 0.2.0 reject a gauge that contains
  `yarnDiameterMm`, because the gauge object is strict.

## [0.1.0] — 2026-10-27

First version (not published as a package).

### Added

- **Engine:** pattern schema with rows, rounds, stitch codes, modifiers and repeat groups;
  expansion and stitch counting; validation of counts and consumption; free-text row
  notation (German and English); gauge from swatch or yarn weight and hook; stitch graph,
  mass–spring relaxation with a fixed seed, measurements and mesh; builder export schema;
  compressed share payloads.
- **Builder:** row-by-row editor with free-text input, undo/redo, local autosave and demo
  patterns; live 3D preview in real size (surface, yarn and point styles) in a web worker.
- **Export and sharing:** JSON export and import, PDF export, "open in TellmeCrochet" links,
  share links and an embeddable read-only viewer.
- **Quality:** unit tests (Vitest) for engine and builder, end-to-end tests (Playwright), CI
  and GitHub Pages deployment.
