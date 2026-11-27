# Pattern format

The canonical, language-neutral representation of a crochet pattern. It is what the engine
validates, expands and renders, what the builder saves, and what other software can read.
Stitches are stored as **codes**, never as display text; rendering to German, US or UK
terminology is a separate concern.

Schema source: `packages/engine/src/schema.ts` (Zod). Version: `schemaVersion: 2` (engine 2.0.0).
Parsers read versions 1 and 2, writers write 2. Version 2 only adds fields and codes (see
[Format version 2](#format-version-2)), so every version-1 document is a valid version-2 document
and needs no migration.

## Part content

A pattern consists of one or more **parts** (head, body, arm…). Each part is a list of rows.

```ts
type PartContent = {
  schemaVersion: 1 | 2;       // writers write 2
  rows: Row[];
  finish?: "open" | "gather" | "flat" | "join"; // v2, see "Finish and stuffing"
  stuffing?: "none" | "light" | "firm";     // v2
};

type Row = {
  id: string;                 // stable UUID — never regenerated on edit or reorder
  label?: string;             // "Round 3"
  type: "row" | "round";      // row = turn at the end; round = continue in a spiral
  ops: Op[];
  stitchCountTarget: number;  // stitches on the fabric after this row, as the author declares
  note?: string;              // free text shown with the row
  color?: string;             // v2: palette id, working colour from the start of this row
  around?: true;              // v2: worked around both sides of the chain before it (oval start)
  ring?: true;                // v2: a foundation chain joined into a ring (chain ring)
};

type Op = StitchOp | RepeatGroup | StitchGroup;

type StitchOp = {
  kind: "stitch";
  code: StitchCode;
  count: number;              // ≥ 1
  modifiers?: ("BLO" | "FLO" | "TOG" | "FP" | "BP")[];
  into?: string;              // display-only note, e.g. "into the chain space"
  color?: string;             // v2: palette id, working colour from this op on
  skip?: number;              // v2, CH only: chain space — the chains count, skip this many stitches
};

type RepeatGroup = { kind: "repeat"; times: number; ops: Op[] };   // nests freely

// v2: all stitches into the same stitch. Contains stitches and repeats, never another group.
type StitchGroup = { kind: "group"; ops: (StitchOp | RepeatGroup)[] };
```

A row with no ops but with a `note` or `label` is a **free instruction** ("insert safety
eyes between rounds 8 and 9"). It is a step for the person crocheting, not a stitch.

## Stitch codes

| Code | Meaning | produces | consumes |
|---|---|---|---|
| `CH` | chain | 0 | 0 |
| `SL_ST` | slip stitch | 1 | 1 |
| `SC` | single crochet (US) / double crochet (UK) | 1 | 1 |
| `HDC` | half double crochet | 1 | 1 |
| `DC` | double crochet (US) / treble (UK) | 1 | 1 |
| `TR` | treble (US) / double treble (UK) | 1 | 1 |
| `DTR` | double treble (US) | 1 | 1 |
| `MR` | magic ring (opens a round) | 0 | 0 |
| `INC` | increase: two stitches into one | 2 | 1 |
| `DEC` | decrease: two stitches worked together | 1 | 2 |
| `INVDEC` | invisible decrease | 1 | 2 |
| `ST` | generic stitch | 1 | 1 |
| `BOBBLE` | bobble (v2) | 1 | 1 |
| `PUFF` | puff stitch (v2) | 1 | 1 |
| `POPCORN` | popcorn (v2) | 1 | 1 |
| `PICOT` | picot: a decorative loop (v2) | 0 | 0 |

**produces** is how many stitches one worked instance adds to the fabric count — the basis
of the stitch-count check (`Σ produces == stitchCountTarget`).
**consumes** is how many stitches of the previous row it is worked into — the basis of the
graph and of the consumes check (`Σ consumes(row n) == Σ produces(row n−1)`).

Modifiers never change the fabric count. `BLO`/`FLO` only affect how a stitch is drawn;
`TOG` turns a stitch that consumes 1 into one that consumes 2 (`SC` + `TOG` = sc2tog).
`FP`/`BP` (v2, front post / back post) work the stitch around the post of the stitch below;
they are valid only on `SC`, `HDC`, `DC`, `TR` and `DTR`, and never both on one stitch
(validation finding `INVALID_MODIFIER`).

Bobble, puff and popcorn stand as tall as a double crochet and are drawn standing proud of
the fabric. A picot sits on the yarn path between its neighbours; nothing is worked into it
and it does not shape the piece.

## Gauge

Optional, carried alongside the pattern in the builder export (`overview.gauge`). The
hand-off to TellmeCrochet turns it into a text step (see
[Hand-off to TellmeCrochet](#hand-off-to-tellmecrochet)).

```ts
type Gauge = {
  stitchesPer10cm?: number;
  rowsPer10cm?: number;
  yarnWeight?: "lace" | "fingering" | "sport" | "dk" | "worsted" | "aran" | "bulky" | "jumbo";
  hookMm?: number;
  yarnDiameterMm?: number;   // yarn thickness in mm, 0 < x ≤ 30 (since engine 0.2.0)
};
```

Resolution order for the stitch size:

1. an explicit swatch (`stitchesPer10cm`/`rowsPer10cm`) wins;
2. otherwise `yarnDiameterMm` + `hookMm`: the thickness is interpolated over the yarn weight
   table (stitch width, row height and standard hook, piecewise linear between the two
   neighbouring weights; proportional below the thinnest and above the thickest weight,
   constant below 0.5 mm and above 12 mm), then scaled by `hookMm` relative to that
   standard hook. It wins over `yarnWeight` when both are given;
3. otherwise defaults from `yarnWeight` + `hookMm`;
4. otherwise the engine default (DK, 4 mm).

Without a swatch the result is flagged as estimated (`source: "yarn-weight"` for cases 2
and 3, `"default"` for case 4). The rendered yarn thickness is `yarnDiameterMm` whenever it
is given — also with a swatch — and otherwise the table value of the yarn weight.

| `yarnWeight` | thickness | stitches / 10 cm | rows / 10 cm | standard hook |
| ------------ | --------: | ---------------: | -----------: | ------------: |
| `lace`       |    1.0 mm |               32 |           32 |        2.0 mm |
| `fingering`  |    1.5 mm |               28 |           28 |        2.5 mm |
| `sport`      |    2.0 mm |               24 |           24 |        3.0 mm |
| `dk`         |    2.5 mm |               20 |           20 |        4.0 mm |
| `worsted`    |    3.0 mm |               16 |           16 |        5.0 mm |
| `aran`       |    3.5 mm |               14 |           14 |        5.5 mm |
| `bulky`      |    5.0 mm |               11 |           11 |        7.0 mm |
| `jumbo`      |    8.0 mm |                7 |            7 |       10.0 mm |

Single crochet is taken as square, as with a swatch that gives only stitches. A circle then
lies flat at 2π ≈ 6.3 increases per round, so six increases lie flat or cup very slightly
(see `flatIncreasesPerRound`).

Parsers older than engine 0.2.0 reject a gauge with `yarnDiameterMm` (the gauge object is
strict).

## Builder export

```ts
type BuilderExport = {
  schemaVersion: 1 | 2;       // writers write 2
  title: string;
  overview: {
    materials?: Material[];
    gauge?: Gauge;
    notes?: string;
    colors?: PaletteColor[];  // v2
  };
  parts: { id?: string; name: string; quantity: number; content: PartContent }[];   // id: v2
  rendered?: { locale: "de" | "en_us" | "en_uk"; rows: string[] };   // a view, not the source
  assembly?: Placement[];     // v2
};

type Material = { kind: "yarn" | "hook" | "accessory"; label: string; colors?: string[]; amount?: string };

type PaletteColor = { id: string; name: string; hex?: string };   // hex: "#rrggbb"

type Placement = {
  id: string;
  kind: "attach" | "eyes" | "embroidery" | "cover";
  part?: string;              // the part that is attached or pulled over ("attach", "cover"): a part id
  target: string;             // the part it is placed on: a part id
  row: string;                // a row id of the target part
  angle: number;              // degrees around the target, see "Assembly"
  spacing?: number;           // distance in stitches, e.g. between two eyes
  size?: number;              // size in mm, e.g. of a safety eye
  note?: string;
  shape?: "dot" | "line" | "smile" | "oval";  // embroidery only, default "dot"
  color?: string;             // embroidery only: a palette colour id (the thread)
};
```

`rendered` is redundant with `parts` and exists so that consumers which only display text
can do so without understanding the op tree.

The schema checks the shape of an export only. Whether ids are unique and references resolve
(colour ids used by rows and stitches, part and row ids used by placements) is reported by
`validateExport`, so that a document with a dangling reference can still be loaded and
repaired.

## Format version 2

Version 2 adds colours, stitch groups, four stitch codes, two modifiers, rounds worked around
a foundation chain, a part's finish and stuffing, part ids and an assembly. Nothing was
removed or renamed. Software that only knows version 1 rejects version-2 documents (the
objects are strict); it needs engine 1.0.0. `Row.around` came later within version 2: a
strict reader built before it rejects rows that have it. So do joins between parts
(`StitchOp.from`, `StitchOp.through`, engine 2.0.0): a strict version-2 reader older than
engine 2.0.0 rejects stitch ops that have them.

Writers write `schemaVersion: 2` on the export and on every part. A document that says
`schemaVersion: 1` but uses anything of version 2 is **rejected by the schema**, so a
version-1 label always means the document can be read by version-1 software:

- a part with `finish`, `stuffing`, a row or stitch `color`, a row with `around` or `ring`, a stitch
  with `from`, `through` or `skip`, a stitch group, one of the codes `BOBBLE`, `PUFF`, `POPCORN`,
  `PICOT` or one of the modifiers `FP`, `BP`;
- an export with `overview.colors`, `assembly`, a part `id`, or a part that says version 2.

A version-2 export may contain parts that say version 1.

### Colours

The palette lists the yarn colours of the whole pattern in `overview.colors`. Rows and
stitches refer to a colour by its `id`:

- `Row.color` changes the working colour at the start of the row,
- `StitchOp.color` changes it at that op.

A change holds until the next one, also across rows — as "change to white" does in a written
pattern. Before the first change the work is in the palette's first colour. A colour id that
is not in the palette is a validation error (`UNKNOWN_COLOR`); the engine ignores it when it
resolves colours (`colorsOfStitches`, `nodeColorIndices`).

```json
{
  "overview": { "colors": [{ "id": "c1", "name": "White", "hex": "#f4f1ea" }, { "id": "c2", "name": "Pink", "hex": "#e8a0b4" }] },
  "parts": [{ "id": "head", "name": "Head", "quantity": 1, "content": { "schemaVersion": 2, "rows": [
    { "id": "r1", "type": "round", "ops": [{ "kind": "stitch", "code": "MR", "count": 1 }, { "kind": "stitch", "code": "SC", "count": 6 }], "stitchCountTarget": 6 },
    { "id": "r2", "type": "round", "color": "c2", "ops": [{ "kind": "stitch", "code": "INC", "count": 6 }], "stitchCountTarget": 12 },
    { "id": "r3", "type": "round", "ops": [{ "kind": "repeat", "times": 6, "ops": [
      { "kind": "stitch", "code": "SC", "count": 1, "color": "c1" },
      { "kind": "stitch", "code": "INC", "count": 1, "color": "c2" }
    ] }], "stitchCountTarget": 18 }
  ] } }]
}
```

Round 1 is white (the first colour), round 2 pink, round 3 alternates white and pink.

In the rendered text (`rendered`, PDF, viewer) a colour change is written in front of the
stitch it starts at, with the palette name: `[Farbe: Weiß] 6 fM` (US `[Color: White]`, UK
`[Colour: White]`). The row notation reads these marks back.

### Stitch groups

A group works all its stitches into **one** stitch of the previous row: "3 sc in the next
stitch", a half-double increase, a shell, a V-stitch, a corner. It consumes one stitch and
produces the sum of its stitches. It may contain stitches and repeats, not another group.

- Chains and picots inside a group are not worked into the stitch; a group that contains
  nothing else (or nothing at all) consumes no stitch and is reported as `EMPTY_GROUP`
  (warning). A row that consists only of such a group of chains is a foundation chain.
- An `INC` inside a group adds its two stitches to the group's stitch: `(INC, SC)` in one
  stitch produces 3 and consumes 1.
- A magic ring, `DEC`, `INVDEC` or a stitch with `TOG` cannot be worked into a single
  stitch; inside a group they are a validation error (`INVALID_GROUP`).
- In the row notation a group is written `(3 fM) in dieselbe M` / `(3 sc) in same st`.

```json
{ "kind": "repeat", "times": 6, "ops": [{ "kind": "group", "ops": [{ "kind": "stitch", "code": "SC", "count": 3 }] }] }
```

Worked into a round of 6, this round consumes 6 and produces 18. A V-stitch is
`{ "kind": "group", "ops": [DC, CH, DC] }`: it consumes 1 and produces 2 (the chain counts
for nothing, as everywhere). In the 3D model the stitches of a group fan out of their shared
stitch like the two stitches of an increase.

### Rounds around a foundation chain (oval start)

Feet, muzzles, hands and fins start oval: a chain, then a round worked **around** it — along
one side of the chain, around its far end, and back along the other side. `Row.around: true`
marks such a round. It must come right after a foundation chain (a row of only chains; free
instructions in between do not count); otherwise validation reports `AROUND_WITHOUT_CHAIN`
(error) and the round is built as a plain round. Only a round goes around: on a row
(`type: "row"`, it turns at its end) `around` is the error `AROUND_ON_ROW`, and the row is
built as a plain row.

```json
[
  { "id": "c", "type": "round", "ops": [{ "kind": "stitch", "code": "CH", "count": 7 }], "stitchCountTarget": 0 },
  { "id": "r1", "type": "round", "around": true, "ops": [
    { "kind": "stitch", "code": "SC", "count": 5 },
    { "kind": "group", "ops": [{ "kind": "stitch", "code": "SC", "count": 3 }] },
    { "kind": "stitch", "code": "SC", "count": 4 },
    { "kind": "stitch", "code": "INC", "count": 1 }
  ], "stitchCountTarget": 14 },
  { "id": "r2", "type": "round", "ops": [
    { "kind": "stitch", "code": "INC", "count": 1 }, { "kind": "stitch", "code": "SC", "count": 4 },
    { "kind": "stitch", "code": "INC", "count": 3 }, { "kind": "stitch", "code": "SC", "count": 4 },
    { "kind": "stitch", "code": "INC", "count": 2 }
  ], "stitchCountTarget": 20 }
]
```

"Ch 7. Round 1: sc in the 2nd ch from the hook, 4 sc, 3 sc in the last ch; on the other side
of the chain: 4 sc, 2 sc in the last ch (14). Round 2: inc, 4 sc, 3 inc, 4 sc, 2 inc (20)."

- **What it works into.** Both sides of every chain: up to twice the chain length. A round
  that works into more is `CONSUMES_OVERFLOW`. Patterns skip the chains next to the hook on
  both sides — as many as the first stitch is tall: 1 for sc ("in the 2nd ch from the hook"),
  2 for hdc and dc ("in the 3rd ch"), 3 for tr — and turn around the far end with one stitch
  group ("3 sc in the last ch"). So a round usually works into 2 × length − 2 × skip − 1
  places: 2n − 3 for sc (11 on 7 chains), 2n − 5 for hdc and dc, 2n − 7 for tr. Only fewer
  than that is `CONSUMES_UNDERFLOW` (its `expected` is that usual number).
- **In the stitch graph** the round walks the chain from the hook end to the far end (side 1)
  and back (side 2): the stitches of side 2 have the same chain nodes as parents, so the
  chain lies inside the oval. With fewer stitches than places, the places are skipped in
  this order: the chain next to the hook on side 1, the far chain on side 2 (the group turns
  there), the chain next to the hook on side 2, then inwards from the hook end, side by side.
  The round is closed (its last stitch sits next to its first); the rounds after it work into
  it like into any round.
- **Shape.** The relaxation treats such a piece as starting closed (like a magic ring): with
  decreases at the end it is gathered and stuffed. Its rounds keep their oval; the canonical
  pose lays the chain along X, so `measure` gives the oval's length as `width`. A lone first
  round is too short for a flat oval around its chain and cups slightly; the rounds after it
  flatten it.
- **Notation.** The row text starts with a mark: `um die Lm-Kette: 5 fM, (3 fM) in dieselbe
  M, 4 fM, 1 Zun` (US/UK `around the chain: …`), after a row colour if there is one. The row
  notation reads it back, also as `um die Kette herum:` or `working around the chain:`.

### Chain ring

Doughnuts, wreaths and rings start with a chain joined into a ring with a slip stitch ("ch 12,
join into a ring"): `Row.ring: true` on the chain row. Only a foundation chain (a row of only
chains) can be a ring; anything else is the error `RING_WITHOUT_CHAIN`.

```json
[
  { "id": "ring", "type": "round", "ops": [{ "kind": "stitch", "code": "CH", "count": 15 }], "stitchCountTarget": 0, "ring": true },
  { "id": "r1", "type": "round", "ops": [{ "kind": "repeat", "times": 3, "ops": [
    { "kind": "stitch", "code": "SC", "count": 4 }, { "kind": "stitch", "code": "INC", "count": 1 }
  ] }], "stitchCountTarget": 18 }
]
```

- **In the stitch graph** the chains lie on a circle and the round after the ring works into
  them in order, as into a round: it is closed, it does not turn, and no chain is skipped at
  the hook (fewer stitches leave the last chains unworked). A round `around` a chain ring is
  `AROUND_WITHOUT_CHAIN`. The ring leaves a hole in the middle.
- **Notation.** The chain row ends with a mark: `15 Lm, zum Ring schließen` (US/UK `15 ch,
  join into a ring`). The row notation reads it back, also as `mit 1 Km zum Ring schließen`
  or `join with a sl st to form a ring`.

### Chain spaces (holes)

Eye holes in a helmet, buttonholes, lace: "4 ch, skip 4" — `StitchOp.skip` on a chain op:

```json
{ "id": "r6", "type": "round", "stitchCountTarget": 24, "ops": [
  { "kind": "stitch", "code": "SC", "count": 10 },
  { "kind": "stitch", "code": "CH", "count": 4, "skip": 4 },
  { "kind": "stitch", "code": "SC", "count": 10 } ] }
```

- **Counting.** The chains of a chain space count as stitches (4 here; plain chains in a row
  count 0) and the op works into nothing: it skips `skip` stitches of the previous row
  (consumes 4). The round above works into each chain like into any stitch.
- **Valid** only on `CH`, outside stitch groups and without `from` / `through`; otherwise
  the error `INVALID_SKIP`. `skip` is at least 1. A row whose chains all have `skip` is no
  foundation chain.
- **In the stitch graph** the chains have no parents and offer one slot each; nothing is
  worked into the skipped stitches. The surface is not closed across the chains, so the
  skipped stitches, the chains and the stitches either side rim a hole.
- **Notation.** `10 fM, 4 Lm, 4 M überspringen, 10 fM` (US/UK `10 sc, 4 ch, skip 4, 10 sc`).
  The row notation reads it back, also as `4 Maschen übergehen` or `ch 4, sk 4 sts`.

### Joining parts while crocheting

Many patterns crochet parts into each other instead of sewing them: the body is worked around
both legs, an arm is caught in a round of the body, a stem starts on the top of a pumpkin, a
tail splits into two branches. A stitch op says so with one of two fields (engine 2.0.0):

- **`from`** — the stitches are worked **into** the stitches of a row of another part, instead
  of the own previous row. They take nothing of the own previous row. A decrease takes two
  stitches there, as it would of its own row.
- **`through`** — the stitches are worked into the own previous row as usual **and through**
  the other part: each stitch takes one more place there. A place of a round is a pair of
  stitches lying on top of each other (the round flattened: its k-th stitch and its k-th from
  the end, as a flat finish pairs them), so a round of 10 offers 5 places; a place of a row
  (`type: "row"`) is one stitch.

Both hold a reference `{ part, copy?, row?, start? }`:

| Field | Meaning |
|---|---|
| `part` | the other part's `id` (`BuilderPart.id`) |
| `copy` | which copy of a part with `quantity` ≥ 2, from 1 (default 1): `copy: 2` is "the second leg". The quantity of a part is one part with copies, so leg 1 and leg 2 are copies of one part `leg` ×2 |
| `row` | the row id in the other part; default: its last row with stitches |
| `start` | index (from 0, in working order) of the first stitch (or place) of that row the op works into. Without it the op continues where the previous join into the same row — same part copy, row and kind — stopped, the first one at 0, in document order: parts, then the copies of a part, then rows. Two branches worked from one round without `start` take its first and its second half |

A part's `quantity` copies all make their own joins, one after the other, so the second copy
of a branch continues where the first stopped. On a part ×2, `start` applies to its first copy
only; the second continues after it (`"start": 0` on a branch ×2 takes stitches 1–6 and 7–12).
Without `start`, the order of the parts in the document decides which stitches a join takes;
the builder's join picker therefore always writes `start`. Not on a stitch that is worked into
nothing (chains, magic ring, picots), not inside a stitch group, and not `from` and `through`
on one op: validation reports `INVALID_JOIN` (error), and such a stitch makes no join.

**Legs into the body.** Leg ×2 (rounds of 18, the first leg fastened off, the second not);
the body starts with a bridge of 3 chains and a round around leg 1, along the bridge, around
leg 2 and back along the other side of the bridge (42):

```json
{ "id": "body", "name": "Körper", "quantity": 1, "content": { "schemaVersion": 2, "rows": [
  { "id": "bridge", "type": "round", "ops": [{ "kind": "stitch", "code": "CH", "count": 3 }], "stitchCountTarget": 0 },
  { "id": "b1", "type": "round", "around": true, "ops": [
    { "kind": "stitch", "code": "SC", "count": 18, "from": { "part": "leg", "copy": 1 } },
    { "kind": "stitch", "code": "SC", "count": 3 },
    { "kind": "stitch", "code": "SC", "count": 18, "from": { "part": "leg", "copy": 2 } },
    { "kind": "stitch", "code": "SC", "count": 3 }
  ], "stitchCountTarget": 42 }
] } }
```

The stitches without `from` work into the bridge, along both of its sides (`around`, see the
oval start), 6 places for 6 stitches.

**An arm caught in a round of the body** ("5 sc through both layers of the arm and the body"):

```json
{ "id": "b8", "type": "round", "ops": [
  { "kind": "stitch", "code": "SC", "count": 7 },
  { "kind": "stitch", "code": "SC", "count": 5, "through": { "part": "arm" } },
  { "kind": "stitch", "code": "SC", "count": 18 }
], "stitchCountTarget": 30 }
```

The arm (last round 10, `finish: "flat"` or `"open"`) offers 5 places; the body round still
works into 30 stitches of its own previous round.

**A stem started on the pumpkin** — its first round works into the last round of the pumpkin
(or a `row` given by id):

```json
{ "id": "s1", "type": "round", "ops": [
  { "kind": "stitch", "code": "SC", "count": 21, "from": { "part": "pumpkin" } }
], "stitchCountTarget": 21 }
```

**A tail split into two branches** — the body ends in a round of 12; the branch is one part ×2
whose first round works into 6 stitches: copy 1 takes stitches 1–6, copy 2 continues with
7–12. With two different parts, the second could also say `"start": 6`:

```json
{ "id": "f1", "type": "round", "ops": [
  { "kind": "stitch", "code": "SC", "count": 6, "from": { "part": "seal", "row": "tail" } }
], "stitchCountTarget": 6 }
```

- **Validation of one part** (`validate`): `from` stitches do not count against the own
  previous row; a first round of only `from` stitches needs no previous row. A row in the
  middle of a part worked only into another part leaves its own previous row unworked:
  `CONSUMES_UNDERFLOW` (warning).
- **Validation across parts** (`validateExport`, see `planJoins`): `JOIN_UNKNOWN_PART`,
  `JOIN_UNKNOWN_COPY`, `JOIN_UNKNOWN_ROW` (the row does not exist or has no stitches),
  `JOIN_SELF` (a part joined to itself), `JOIN_CYCLE` (parts joined into each other in a
  circle), `JOIN_OVERFLOW` (beyond the end of the other part's row), `JOIN_OVERLAP` (stitches
  another join already took) — all errors; `JOIN_UNDERFLOW` (stitches of the other row left
  free), `THROUGH_NOT_FLAT` (`through` on a row that is not the other part's edge, or on an end
  that is gathered shut — set its finish to `flat` or `open`), `JOIN_INTO_GATHERED` (`from` into
  a last round whose `finish` is `gather` — the work goes on from it, set it to `open`) and
  `JOINED_AND_PLACED` (an `attach` placement the join overrides, see Assembly) — warnings. The
  own next row of the other part may work into the same row as usual (front and back loops);
  it is not counted.
- **Shape.** Parts joined this way form one component; `buildJoinedModels(doc)` relaxes it as
  one piece: every part copy keeps its own stitch graph, finish and stuffing, the joins become
  links (a `from` stitch to the stitches it is worked into, a `through` stitch half a stitch
  height above the place it goes through, the two stitches of a pair pulled onto each other).
  The component's root — its copy with the most stitches, ties broken by part id, then copy —
  keeps its canonical pose; the others start fitted onto it — a `from` part continues the
  growth of the row it works into (leaning outwards by what it leaves free), a `through` part
  sticks out along the surface normal. A part whose last round is worked into by `from` is not
  gathered by default. The fabric across `from` joins, including where a run of joined stitches
  meets the row's own stitches (a leg next to the bridge), is handed out as a bridge mesh
  (`JoinedComponent.bridge`). The result does not depend on the order of the parts (only which
  stitches a join without `start` takes does). Parts joined in a circle (`JOIN_CYCLE`) are not
  relaxed together and show unjoined. `buildModel` of a single part is unchanged: a part with
  `from` rows shows on its own, those stitches without parents.
- **Assembly.** `composeAssembly(doc, models, { joined })` draws the copies of a joined
  component where the joint relaxation put them, moving rigidly with the component's root.
  The root is placed like any part: an `attach` placement sews it — and everything crocheted
  onto it — on (a tail with its branches onto a body); without one it stands as a group of its
  own. The other copies of a component take no placement: a part's placements go, in order,
  to its copies that are not joined below a root (of legs ×3 whose first two are joined into
  the body, the third takes the first placement); a placement left over for a part with
  joined copies is ignored (`JOINED_AND_PLACED`, in the assembly `JOINED`). Other parts are
  sewn onto joined parts, and eyes set on them, as usual.
- **Notation.** A join follows its stitch: `18 fM aus Teil Bein 1`, `21 fM aus Teil Kürbis
  (Runde 12)`, `6 fM aus Teil Robbe (Runde 15, ab M 7)`, `5 fM zusammen mit Teil Arm` (US/UK:
  `18 sc from part Leg 1`, `5 sc together with part Arm`); the copy number shows for a part
  ×2, a row by its number in the other part, a start by its stitch counted from 1. With the
  document's parts the row notation reads these back and what patterns write: `18 fM um Bein
  1`, `18 fM um das erste Bein`, `18 sc around the second leg`, `5 fM mit dem Arm`, `4 sc on the
  arm`, `5 sc through both layers of the arm and the body`. Plain “in” names no part (“6 sc in
  ring” is the magic ring, also with a part called “Ring”); words for where a stitch goes in its
  own work (ring, chain, loop, stitch) name a part only after `aus Teil` / `from part`.

### Finish and stuffing

`PartContent.finish` says how the last round is closed:

| `finish` | Meaning |
|---|---|
| `"open"` | left open (an arm sewn on open, a hat) |
| `"gather"` | pulled shut through the front loops (the end of a ball) |
| `"flat"` | flattened and crocheted shut through both layers (an ear, a flat arm) |
| `"join"` | sewn onto the chain ring the part starts with: a ring, a doughnut, a wreath (a torus) |

`PartContent.stuffing` is `"none"`, `"light"` or `"firm"`. Without these fields the engine
guesses: a piece that starts with a magic ring (or with a chain and a round around it),
consists of rounds and ends with fewer than half the stitches of its widest round is gathered
and stuffed firmly; anything else is open and not stuffed. A flat-finished part is not stuffed
unless it says so.

`join` needs a part that starts with a chain ring (`Row.ring`) and ends in a round; otherwise
it is the warning `JOIN_WITHOUT_RING` and the part stays open. The last round is sewn onto the
ring stitch by stitch (both walked at the same pace, so a last round of 15 meets a ring of 15
one to one), which closes the surface into a torus; without a `stuffing` it is stuffed firmly.
Typical: the front grows out from the ring, the back comes back in to the ring's size.

### Assembly

`assembly` places parts, safety eyes and embroidery on other parts. Parts are referenced by
`BuilderPart.id`, which has to be unique and stay the same when parts are renamed or moved.

- `row`: the placement sits between this row of the target and the next one.
- `angle`: degrees around the target's rounds. `0` is the **front**, opposite the start of the
  round (where the jogs of a spiral line up at the back); positive angles turn to the right
  **as seen from the front**, so `90` is on the right of the picture and `-90` on the left.
- `spacing` is in stitches, `size` in millimetres.
- Embroidery has a `shape`: `dot` (a knot or small satin-stitched spot, `size` across; the
  default), `line` (a straight stitch across the round, `size` long), `smile` (a curved mouth,
  `size` wide, its middle about a quarter of its width below its ends) or `oval` (a flat patch
  such as a cheek, `size` wide). `color` names the thread by its palette colour id; a colour
  that is not in the palette is reported as `UNKNOWN_COLOR` (a warning). Eyes and attached
  parts ignore both fields.
- `cover` pulls `part` over `target` like a helmet or a cap: the part's last round goes round
  the target between `row` and the next row, its first round over the target's start (its
  magic ring); the rim is sewn on there all the way round. `angle` turns it about the shared
  axis so that its front (angle 0 of its last round) faces the target's angle `angle`. The
  part should be left open (`finish: "open"`), otherwise `COVER_NOT_OPEN` (a warning). In 3D a
  cover that is a little too small for its target stretches over it.

The angle refers to the target part in its **own pose**, the pose the engine relaxes every
part into:

- Rounds: **up is the direction the rounds grow**, the magic ring (the first round) is at the
  bottom. "Seen from the front" means looking at the front (angle 0) with the rounds growing
  upwards. This holds for every part, also for one worked from the top down (a hat, a head
  started at the crown): its angles are still counted with its first round at the bottom. Turned
  the right way up, such a part has right and left swapped — that is up to the assembly in 3D,
  which places the parts; the placement itself never depends on how a part is put on.
- Flat pieces (rows): the piece lies with its rows running left to right and growing upwards,
  the front (the side the surface normal points to) facing the viewer. The angle runs along
  the row: `-180` is the left end, `0` the middle, `180` the right end; the normal is the
  front's.

```json
"assembly": [
  { "id": "eyes", "kind": "eyes", "target": "head", "row": "r9", "angle": 0, "spacing": 6, "size": 8 },
  { "id": "ear-l", "kind": "attach", "part": "ear", "target": "head", "row": "r4", "angle": -40, "note": "sew on flat" },
  { "id": "nose", "kind": "embroidery", "target": "head", "row": "r11", "angle": 0, "size": 4 },
  { "id": "mouth", "kind": "embroidery", "target": "head", "row": "r12", "angle": 0, "size": 14, "shape": "smile", "color": "black" }
]
```

`placementAnchor(graph, rowId, angle)` returns the point and the outward normal of a
placement on a relaxed part; `anchorOfNode(graph, node)` is its inverse (the row and angle of
a stitch).

`composeAssembly(doc, models)` builds the assembled scene from the relaxed parts. How the
engine reads a placement in 3D:

- The part nothing is attached *with* (no `attach` placement of its own) stays in its own
  pose; with several such parts the one that has something attached to it, then the largest,
  is the centre and the others are set beside it.
- An attached part is sewn on with its **last row** (the open end, the flat seam or the
  gathered end). Its centre goes to the placement's point, the part points outwards along
  the surface normal (its first row is the tip). Its front (angle 0) turns towards the
  target's front; a flat-finished part (or a piece in rows) lays its seam along the target's
  round instead. A placement on the target's last row is centred on that end (a head on the
  open top of a body); the angle then only turns the part. Where the front of a part is read
  from a round of fewer than 12 stitches (a magic ring, the last rounds before gathering), the
  nearest round with 12 or more gives it instead: a small round's first stitch is a poor
  guide to where the front is.
- A **ring** (`finish: "join"`) that is not sewn onto anything stands up, its hole towards
  the viewer and its front (angle 0) at the top; angles on it read like a clock face (180 at
  the bottom, where a doughnut's face and legs go). The assembly text says so too: "oben",
  "unten", "−132° (unten links)".
- A **patch** — an open part much flatter than it is wide (a disc: an egg yolk, a face
  patch, a tummy) — is sewn on flat: it lies on the surface it is sewn to, following its
  curve, and its angle 0 points up along the target's axis — the real up, also on a target
  that hangs upside down in the toy (a head started at the crown). Angles on a patch read like
  a clock face seen from outside: 0 at the top, 90 to the right, 180 at the bottom.
- `attach` placements of the same part apply to its copies in order. A part with quantity 2
  or more and a single placement gets its second copy mirrored: same row, angle `-angle`
  (ears, arms, legs). Copy *k* of an attached part goes onto copy *k* of its target when the
  target has one.
- `eyes`: two eyes at `angle ± spacing / 2` stitches along the row (one eye without
  `spacing`), `size` mm across (10 mm when missing), half sunk into the surface.

Placements whose part, target or row does not exist, parts attached to themselves and
cycles (A on B, B on A) are reported; the parts concerned are set beside the scene.

## Share links

A share link carries a complete `BuilderExport` in the URL **fragment**, so it works without
any server — browsers never send the fragment to the host. Source:
`packages/engine/src/share.ts` (`encodeShare`, `decodeShare`, `readShareFragment`).

### Payload

```
payload = "v1." + base64url( deflate-raw( UTF-8( JSON.stringify(BuilderExport) ) ) )
```

- **`v1.`** — format version. Decoders refuse any other prefix (`v2.` …) instead of guessing.
- **base64url** — RFC 4648 §5 alphabet (`A–Z a–z 0–9 - _`). Encoders write no padding;
  decoders accept up to two trailing `=` and ignore them.
- **deflate-raw** — raw DEFLATE (RFC 1951) without zlib or gzip header, as produced by
  `new CompressionStream("deflate-raw")`. The stream must end exactly at the last byte;
  trailing bytes make the payload invalid.
- **JSON** — the UTF-8 encoded `BuilderExport` described above (`rendered` included when
  the producer has it).

### Limits

| Limit | Value | When exceeded |
|---|---|---|
| Encoded payload | 262,144 characters (256 Ki) | refused before decoding |
| Decompressed JSON | 2,097,152 bytes (2 MiB) | decompression stops; refused |
| JSON nesting (objects and arrays) | 200 levels | refused before schema validation |

Decoders must enforce the decompressed limit **while** inflating (feed the input in small
slices and stop at the limit), not after — a few KiB of DEFLATE can expand to gigabytes.
Encoders must not produce payloads beyond these limits.

### Decoding

1. Take the value of the `data` parameter of the fragment (`#data=…`; it may also follow
   other `&`-separated parameters), and URL-decode it.
2. Trim surrounding whitespace (including Unicode whitespace such as no-break space, the
   byte order mark or line separators) and drop trailing `=` padding. This is the
   **canonical payload**; links passed on to other pages carry it in this form.
3. Check the length limit and the `v1.` prefix, decode base64url, inflate within the limit.
4. Decode UTF-8 strictly, parse JSON, check the nesting depth, then validate against
   `BuilderExport` (`schemaVersion` 1 or 2). Anything that fails is rejected — never partially
   shown.

The reference decoder reports failures as `ShareDecodeError` with a `code`: `malformed`
(prefix, characters, compression, UTF-8 or JSON), `too-large`, `invalid` (not a valid
`BuilderExport`, or nested too deeply) or `unsupported` (the runtime lacks
`DecompressionStream` with `deflate-raw`).

### URLs

| Purpose | URL |
|---|---|
| Viewer (read-only page with 3D model and rows) | `<builder>/viewer/#data=<payload>` |
| Embed (compact viewer for an `<iframe>`) | `<builder>/viewer/?embed=1#data=<payload>` |
| Open in the builder for editing | `<builder>/#data=<payload>` |

`<builder>` is wherever the builder is deployed, e.g. `https://gerray.github.io/CrochetBuilder`.
The builder removes the fragment from the address bar after reading it and asks before it
replaces a document that is not empty.

## Hand-off to TellmeCrochet

TellmeCrochet, the companion app for crocheting along a pattern, keeps its own copy of
**format version 1** and creates new patterns from **drafts**. It does not read
`BuilderExport`, so the builder converts the export into a draft in TellmeCrochet's structure and
wraps it in an **envelope**. Source: `packages/engine/src/tellmecrochet.ts`
(`toTellmeCrochetDraft`, `toTmcEnvelope`, `tmcPartKeys`; Zod schemas `TmcDraftSchema`,
`TmcEnvelopeSchema`).

The envelope gets there in one of two ways; there is no link and no web page in between:

- **As a file:** "Für TellmeCrochet speichern (.json)" saves it as `<title>.tellmecrochet.json`,
  plain pretty-printed JSON, which the app can open.
- **Into the account:** "Zu TellmeCrochet hochladen" signs in with the person's TellmeCrochet
  account and uploads the envelope with its [part keys](#part-keys). Uploading the same document
  again updates that project. An upload leaves out a title or material list that is empty, so the
  project keeps its own. The builder offers this only when the build is configured for it.

### Envelope

```ts
type TmcEnvelope = {
  format: "tmc-draft";                    // fixed
  version: 1;                             // envelope version; a receiver refuses others
  sourceNotation: "de" | "us" | "uk";     // notation of all text in the draft; the builder writes "de"
  originHint: "self_created" | "imported";
  draft: TmcDraft;
};

type TmcDraft = {
  schemaVersion: 1;
  title?: string;                         // left out when empty
  materials?: TmcMaterial[];              // the builder always writes the list (maybe empty)
  parts: TmcDraftPart[];                  // at least one
};

type TmcDraftPart = {
  name: string;                           // never empty
  quantity: number;                       // integer ≥ 1
  content: { schemaVersion: 1; rows: TmcRow[] };   // at least one row, ids unique per part
  stitchCheck: { rowId: string; expected: number; actual: number; ok: boolean }[];
};

type TmcRow = {                           // a version-1 row: no colours
  id: string; label?: string; type: "row" | "round";
  ops: TmcOp[];                           // version-1 codes and modifiers (BLO, FLO, TOG) only, no groups
  stitchCountTarget: number;
  note?: string;
};

type TmcMaterial = {
  kind: "yarn" | "hook" | "accessory";
  label: string;                          // never empty
  colors?: string[];                      // no empty entries
  amount?: string;                        // never empty
};
```

All objects are strict: unknown fields make the envelope invalid. `stitchCheck` has one entry
per row, in row order: `actual` is the sum of the stitches the row's ops produce
(`STITCH_PROPERTIES`), `ok` is `actual === expected`. A free instruction (see below) has
`stitchCountTarget: 0` and checks green.

**`originHint`** says where the pattern presumably comes from: the builder writes `imported`
as soon as the document has taken in text through "Anleitung einfügen" (pasting a pattern text)
and for a document opened from a file or a link, and `self_created` only for documents started
with "Neu" or from a demo. The builder remembers this next to the stored document (undo and redo
restore it; undoing a paste keeps `imported`), not in the format. **No decision is based on it:**
whether a pattern counts as the person's own creation is what she says herself, when she uploads
or imports it for the first time, without anything preselected.

### Part keys

Next to an uploaded envelope go its part keys (`tmcPartKeys`): one string per entry of
`draft.parts`, in the same order, so the receiver can follow a part from one upload to the next.
A part's key is its `id`, at most 200 characters; the generated part `Zusammensetzen` is always
`assembly`, which no other part takes (a part with that id becomes `assembly-2`). Keys are unique. The builder gives every part an `id` at its
first upload, so moving or renaming a part keeps the key. In an export without ids, as from a
version-1 file, `tmcPartKeys` falls back on the position: `teil-1`, `teil-2`, …

Row ids in a draft are deterministic as well: repeated exports of the same document give the same
ids, also for the steps the conversion adds (see the table below).

### Mapping

| Builder export | In the draft |
|---|---|
| `title` | `title` (trimmed; left out when empty) |
| part `name`, `quantity` | `name` (empty → `Teil n`), `quantity` |
| row without version-2 features | same row (colours removed); `stitchCountTarget` 0 on a row with stitches ("no number given") → the counted stitches |
| row with stitch groups, BOBBLE/PUFF/POPCORN/PICOT or FP/BP, with `around` or `ring`, or with a join (`from`, `through`) | **text**: free instruction, `label` = "Runde 3", `note` = the full German line, e.g. `Runde 3: 6× ((3 fM) in dieselbe M) (18)`, `Runde 2: um die Lm-Kette: 5 fM, (3 fM) in dieselbe M, 4 fM, 1 Zun (14)`, `Runde 2: um die Lm-Kette: 18 fM aus Teil Bein 1, 3 fM, 18 fM aus Teil Bein 2, 3 fM (42)`; a join writes the stitch each copy starts at, one line per copy when they differ: `Flosse 1: Runde 1: 6 fM aus Teil Robbe (6) · Flosse 2: Runde 1: 6 fM aus Teil Robbe (ab M 7) (6)` |
| rows after such a row | keep their number as `label` ("Runde 4"), because the receiver numbers only rows with stitches |
| free instruction (no stitches, with text) | same row; with both label and note the note reads `Label: note` (the receiver shows the note, else the label); rows with neither stitches nor text are left out |
| colour at the start of a row | **text**: an instruction before the row, `Farbwechsel: Weiß`, when the colour really changes; with two or more palette colours each part first states its starting colour, `Farbe: …` |
| colour change inside a row | **text**: appended to the row's `note`, `Farbwechsel in dieser Runde: 6 fM, [Farbe: Weiß] 6 fM` (`Reihe` for rows); marks that repeat the working colour are left out, here and in rows that became text |
| `stuffing`, `finish` | **text**: instructions at the end of the part (`Füllung: fest mit Füllwatte füllen.`, `Abschluss: …`) |
| `overview.notes`, `overview.gauge` | **text**: instructions at the start of the first part (`Hinweise: …`, `Maschenprobe: … · Garn: DK · Nadel: 3,5 mm`) |
| `assembly` | **text**: an extra last part `Zusammensetzen` (quantity 1), one instruction per placement, e.g. `Kopf: Sicherheitsaugen 12 mm vorne zwischen Runde 8 und 9 einsetzen, 6 Maschen Abstand.`; a placement the join overrides (`JOINED_AND_PLACED`) is left out |
| `overview.colors` (palette) | colour names added to the yarn material (one yarn: its `colors`; none: a new yarn `Garn`; several: a new yarn `Garnfarben`) |
| `overview.materials` | trimmed; entries with an empty label are left out, empty colours and amounts dropped |
| part without rows | one instruction `Für dieses Teil sind noch keine Reihen angegeben.` |
| row ids | kept. Ids of added steps (`<row>-farbe`, `tmc-hinweise`, `tmc-fuellung` …) never take a row's id, and a repeated id in a part, from its second occurrence on, get the next free `-2`, `-3`, … |
| text | NUL characters are left out and a lone surrogate becomes U+FFFD, in every string |
| `rendered`, part `id`s | not carried |

A free instruction is a row with `ops: []` and its text in `note`; TellmeCrochet's guided mode
shows it as a step of its own. Nothing is dropped silently: the converter returns a list of
everything it carried differently (`losses`, with a German message each), and the builder shows
a short summary before it uploads.

### What a receiver implements

1. Validates the envelope against `TmcEnvelope` (strict). Any failure is shown as an error;
   nothing is partially imported.
2. Asks whether the pattern is the person's own creation, with nothing preselected; `originHint`
   plays no part in this. The stored origin is "self-created" only after an explicit
   confirmation, otherwise "imported".
3. Creates a draft from `draft` as it is (it already matches the draft structure), with
   `sourceNotation` as the draft's notation, and recomputes `stitchCheck` with its own check rather
   than trusting the received one.

## Example: an amigurumi sphere

```json
{
  "schemaVersion": 2,
  "finish": "gather",
  "stuffing": "firm",
  "rows": [
    { "id": "r1", "type": "round", "ops": [{ "kind": "stitch", "code": "MR", "count": 1 }, { "kind": "stitch", "code": "SC", "count": 6 }], "stitchCountTarget": 6 },
    { "id": "r2", "type": "round", "ops": [{ "kind": "stitch", "code": "INC", "count": 6 }], "stitchCountTarget": 12 },
    { "id": "r3", "type": "round", "ops": [{ "kind": "repeat", "times": 6, "ops": [{ "kind": "stitch", "code": "SC", "count": 1 }, { "kind": "stitch", "code": "INC", "count": 1 }] }], "stitchCountTarget": 18 },
    { "id": "r4", "type": "round", "ops": [{ "kind": "repeat", "times": 6, "ops": [{ "kind": "stitch", "code": "SC", "count": 2 }, { "kind": "stitch", "code": "INC", "count": 1 }] }], "stitchCountTarget": 24 },
    { "id": "r5", "type": "round", "ops": [{ "kind": "stitch", "code": "SC", "count": 24 }], "stitchCountTarget": 24 },
    { "id": "r6", "type": "round", "ops": [{ "kind": "repeat", "times": 6, "ops": [{ "kind": "stitch", "code": "SC", "count": 2 }, { "kind": "stitch", "code": "DEC", "count": 1 }] }], "stitchCountTarget": 18 },
    { "id": "r7", "type": "round", "ops": [{ "kind": "repeat", "times": 6, "ops": [{ "kind": "stitch", "code": "SC", "count": 1 }, { "kind": "stitch", "code": "DEC", "count": 1 }] }], "stitchCountTarget": 12 },
    { "id": "r8", "type": "round", "ops": [{ "kind": "stitch", "code": "DEC", "count": 6 }], "stitchCountTarget": 6 }
  ]
}
```

Round 3 consumes 12 stitches (6 × (1 + 1)) and produces 18 (6 × (1 + 2)); round 2 produced
12. Both checks pass for every round of this pattern.
