let mode = 1;        // 0: pastel  1: default  2: yellow
let cutMode = false; // C key: cutting mode on/off

const PASTEL = [
  "#C9A7B8", "#B7C3B1", "#B8D2C8",
  "#C7C0D9", "#D9C6A5", "#B7B1A6",
  "#BFC7D0", "#B9C45A"
];

const BLACKS = ["#000000", "#111111", "#1A1A1A"];

// cut -> fragment -> after N frames, become a rectangle again
let settleFrames = 20;

// save original blocks so R can restore
let originalBlocksData = [];

let cell = 24;
let cols, rows;

let blocks = [];
let moveInterval = 10;

let osc, env;
let audioOn = false;

// band rows + digits
let bandRows = [8, 14, 22, 30];
let bandDigits = ["0", "2", "4", "8"];

// falling digits (the dropped "00/22/44/88")
let fallingDigits = [];
let prevTouched = [];
let droppedThisLoop = [];

// diagonal circles
let diagCount = 0;
let diagStepFrames = 8;
let diagHoldFrames = 180;
let diagHolding = false;
let diagHoldStart = 0;


// ------------------------------------------------------------
// setup
// ------------------------------------------------------------
function setup() {
  createCanvas(900, 900);

  cols = floor(width / cell);
  rows = floor(height / cell);

  textFont("monospace");
  textSize(cell * 0.6);
  textAlign(LEFT, TOP);

  // sound
  osc = new p5.Oscillator("square");
  env = new p5.Envelope();
  env.setADSR(0.001, 0.03, 0.0, 0.05);
  env.setRange(0.15, 0);
  osc.start();
  osc.amp(0);

  // blocks (hardcoded)
  blocks.push(new Block(2, 2, 6, 6));
  blocks.push(new Block(22, 3, 12, 10));
  blocks.push(new Block(10, 10, 8, 8));
  blocks.push(new Block(6, 18, 4, 12));
  blocks.push(new Block(28, 20, 6, 14));
  blocks.push(new Block(14, 26, 10, 8));

  // thin blocks
  blocks.push(new Block(17, 5, 1, 12));
  blocks.push(new Block(24, 12, 1, 10));
  blocks.push(new Block(8, 8, 1, 10));

  // band state arrays
  for (let r = 0; r < rows; r++) {
    prevTouched[r] = [];
    droppedThisLoop[r] = [];
    for (let c = 0; c < cols; c++) {
      prevTouched[r][c] = false;
      droppedThisLoop[r][c] = false;
    }
  }

  saveOriginalBlocks();
}


// ------------------------------------------------------------
// draw loop
// ------------------------------------------------------------
function draw() {
  // background + outer grid stroke by mode
  if (mode === 0) {
    background(245, 238, 226);
    stroke(200, 170, 140);
  } else if (mode === 1) {
    background(225);
    stroke(170);
  } else {
    background("#FFE600");
    stroke(0, 0, 0, 35);
  }

  strokeWeight(1);

  // outer grid
  for (let i = 0; i < cols; i++) {
    let x = i * cell;
    line(x, 0, x, height);
  }
  for (let j = 0; j < rows; j++) {
    let y = j * cell;
    line(0, y, width, y);
  }

  // band interaction + draw
  applyDiagonalHitsToBand();
  drawBandRow(8);
  drawBandRow(14);
  drawBandRow(22);
  drawBandRow(30);

  // diagonal circles
  drawDiagonalEllipses();

  // CUT MODE: only do this when cutMode is ON
  if (cutMode) {
    cutBlocksByDiagonal();      // cut blocks into 2 fragments
    settleFragmentsToRects();   // after some frames, make fragments rectangles again
  }

  // falling digits (behind blocks)
  updateFallingDigits();

  // remove fragments that went out
  blocks = blocks.filter(b => !b.dead);

  // blocks draw + move
  let movedThisFrame = false;
  for (let b of blocks) {
    if (frameCount % moveInterval === 0) {
      let didMove = b.step();
      if (didMove) movedThisFrame = true;
    }
    b.display();
  }

  if (movedThisFrame) playTick();
}


// ------------------------------------------------------------
// band helpers
// ------------------------------------------------------------
function getBandText(rowIndex) {
  let idx = bandRows.indexOf(rowIndex);
  if (idx === -1) return "";
  return bandDigits[idx].repeat(2);
}

function drawBandRow(rowIndex) {
  let y = rowIndex * cell + cell * 0.5;

  textAlign(CENTER, CENTER);
  textSize(cell * 0.65);

  if (mode === 2) fill(0);            // yellow => black
  else if (mode === 0) fill("#743014"); // pastel => brown
  else fill(40);                      // default => dark gray

  noStroke();

  let txt = getBandText(rowIndex);

  for (let c = 0; c < cols; c++) {
    if (droppedThisLoop[rowIndex][c]) continue; // this cell is blank until diagonal loop resets
    let x = c * cell + cell * 0.5;
    text(txt, x, y);
  }

  textStyle(NORMAL);
  textSize(cell * 0.6);
  textAlign(LEFT, TOP);
}


// ------------------------------------------------------------
// sound
// ------------------------------------------------------------
function playTick() {
  if (!audioOn) return;
  let f = random([220, 247, 262, 294, 330, 392]);
  osc.freq(f);
  env.play(osc);
}


// ------------------------------------------------------------
// diagonal "absolute zone"
// the diagonal is (i, rows-1-i), only for the current length diagCount
// ------------------------------------------------------------
function isOnDiagonalCell(c, r) {
  let i = c;
  if (i < 0 || i >= diagCount) return false;
  return r === (rows - 1 - i);
}


// ------------------------------------------------------------
// Block
// if cells === null => normal rectangle block
// if cells is array => fragment made of "pixel cells"
// ------------------------------------------------------------
class Block {
  constructor(gx, gy, gw, gh, cells = null) {
    this.gx = gx;
    this.gy = gy;
    this.gw = gw;
    this.gh = gh;

    this.dx = -1;
    this.dy = 1;

    this.col = pickBlockColor();

    // fragment support
    this.cells = cells; // null => normal block, array => fragment
    this.baseGX = gx;
    this.baseGY = gy;

    // wiggle (only x wiggle, y wiggle is 0 so it doesn't "stick" near diagonal)
    this.wigX = 0;
    this.wigY = 0;
    this.wigTimer = 0;

    this.age = 0; // how long fragment existed
    this.dead = false;
  }

  isFragment() {
    return this.cells !== null;
  }

  updateWiggle() {
    if (this.wigTimer <= 0) {
      this.wigX = random([-1, 0, 1]);
      this.wigY = 0; // IMPORTANT: no y wiggle (feels less stuck near diagonal)
      this.wigTimer = 6;
    } else {
      this.wigTimer--;
      if (this.wigTimer === 1) {
        this.wigX = 0;
        this.wigY = 0;
      }
    }
  }

  step() {
    // fragment: spread sideways + slowly go down -> disappear
    // fragment: keep moving down-left (no side spread)
// fragment: spread sideways + slowly go down -> disappear
if (this.isFragment()) {
  this.updateWiggle();

  // sideways always
  let sx = this.dx;

  // down only sometimes (so it drifts down slowly)
  let sy = 0;
  if (frameCount % 3 === 0) sy = this.dy;

  let nx = this.gx + sx;
  let ny = this.gy + sy;

  // left/right wrap
  if (nx + this.gw < 0) nx = cols - 1;
  if (nx > cols) nx = -this.gw;

  // if it went below the screen -> delete
  if (ny > rows) {
    this.dead = true;
    return true;
  }

  this.gx = nx;
  this.gy = ny;

  this.baseGX = this.gx;
  this.baseGY = this.gy;

  this.age++;
  return true;
}

    let r = random();
    let sx = this.dx;
    let sy = this.dy;

    if (r < 0.2) {
      sx = random([-1, 0, 1]);
      sy = random([-1, 0, 1]);
    }

    let nx = this.gx + sx;
    let ny = this.gy + sy;

    // wrap
    if (nx + this.gw < 0) nx = cols - 1;
    if (nx > cols) nx = -this.gw;
    if (ny > rows) ny = -this.gh;
    if (ny + this.gh < 0) ny = rows - 1;

    this.gx = nx;
    this.gy = ny;

    return (sx !== 0 || sy !== 0);
  }

  display() {
    // fragment draw
    if (this.isFragment()) {
      this.drawCells();
      return;
    }

    // normal block draws as pixel cells (so diagonal absolute zone can be empty)
    noStroke();
    fill(this.col);

    for (let rr = 0; rr < this.gh; rr++) {
      for (let cc = 0; cc < this.gw; cc++) {
        let wc = this.gx + cc;
        let wr = this.gy + rr;

        // CUT MODE absolute zone: don't draw any cell on the diagonal
        if (cutMode && isOnDiagonalCell(wc, wr)) continue;

        rect(wc * cell, wr * cell, cell, cell);
      }
    }

    // inside grid outlines (cell outlines)
    if (mode === 0) stroke("#84592B");
    else if (mode === 1) stroke(255, 255, 255, 100);
    else stroke(255, 255, 255, 85);

    strokeWeight(1);

    for (let rr = 0; rr < this.gh; rr++) {
      for (let cc = 0; cc < this.gw; cc++) {
        let wc = this.gx + cc;
        let wr = this.gy + rr;

        if (cutMode && isOnDiagonalCell(wc, wr)) continue;

        let x = wc * cell;
        let y = wr * cell;

        line(x, y, x + cell, y);
        line(x, y, x, y + cell);
        line(x + cell, y, x + cell, y + cell);
        line(x, y + cell, x + cell, y + cell);
      }
    }

    // numbers in block (same as before)
    noStroke();
    fill(255, 255, 255, 180);
    let d = random(["0","1","2","3","4","5","6","7","8","9"]);
    text(d, this.gx * cell + cell * 0.2, this.gy * cell + cell * 0.15);
    text(d, this.gx * cell + cell * 5, this.gy * cell + cell * 2.5);
  }

  drawCells() {
    noStroke();
    fill(this.col);

    // fill fragment pixels
    for (let p of this.cells) {
      let c = (this.baseGX + this.wigX) + p.c;
      let r = (this.baseGY + this.wigY) + p.r;

      // CUT MODE absolute zone: the diagonal stays empty
      if (cutMode && isOnDiagonalCell(c, r)) continue;

      rect(c * cell, r * cell, cell, cell);
    }

    // outlines
    if (mode === 0) stroke("#84592B");
    else if (mode === 1) stroke(255, 255, 255, 100);
    else stroke(255, 255, 255, 85);

    strokeWeight(1);

    for (let p of this.cells) {
      let c = (this.baseGX + this.wigX) + p.c;
      let r = (this.baseGY + this.wigY) + p.r;

      if (cutMode && isOnDiagonalCell(c, r)) continue;

      let x = c * cell;
      let y = r * cell;

      line(x, y, x + cell, y);
      line(x, y, x, y + cell);
      line(x + cell, y, x + cell, y + cell);
      line(x, y + cell, x + cell, y + cell);
    }
  }
}


// ------------------------------------------------------------
// diagonal circles loop
// (when it resets, band loop resets too)
// ------------------------------------------------------------
function drawDiagonalEllipses() {
  let maxDiag = min(cols, rows);

  if (!diagHolding) {
    if (frameCount % diagStepFrames === 0 && diagCount < maxDiag) {
      diagCount++;
    }
    if (diagCount >= maxDiag) {
      diagHolding = true;
      diagHoldStart = frameCount;
    }
  } else {
    if (frameCount - diagHoldStart >= diagHoldFrames) {
      diagCount = 0;
      diagHolding = false;
      resetBandLoop(); // band comes back when diagonal loop restarts
    }
  }

  for (let i = 0; i < diagCount; i++) {
    let gx = i;
    let gy = (rows - 1) - i;

    let cx = gx * cell + cell * 0.5;
    let cy = gy * cell + cell * 0.5;

    ellipse(cx, cy, cell * 0.55, cell * 0.55);
  }
}


// ------------------------------------------------------------
// colors
// ------------------------------------------------------------
function pickBlockColor() {
  if (mode === 0) return color(random(PASTEL));
  if (mode === 1) return color(30, 60, 200);
  return color(random(BLACKS));
}


// ------------------------------------------------------------
// input
// ------------------------------------------------------------
function mousePressed() {
  userStartAudio();
  audioOn = !audioOn;
}

function keyPressed() {
  if (key === "1") mode = 0;
  if (key === "2") mode = 1;
  if (key === "3") mode = 2;

  // C toggles cutting mode
  if (key === "c" || key === "C") cutMode = !cutMode;

  // R restores the original blocks
  if (key === "r" || key === "R") restoreOriginalBlocks();

  // recolor blocks on mode switch (same behavior you had)
  for (let b of blocks) {
    b.col = pickBlockColor();
  }
}


// ------------------------------------------------------------
// band interaction: only drop once per diagonal loop per cell
// ------------------------------------------------------------
function applyDiagonalHitsToBand() {
  let nowTouched = {};

  for (let i = 0; i < diagCount; i++) {
    let c = i;
    let r = (rows - 1) - i;

    if (bandRows.indexOf(r) === -1) continue;

    nowTouched[`${r},${c}`] = true;

    // first touch this loop => drop once
    if (!prevTouched[r][c] && !droppedThisLoop[r][c]) {
      spawnFallingDigit(c, r, getBandText(r));
      droppedThisLoop[r][c] = true;
    }
  }

  // update prevTouched only for band rows
  for (let k = 0; k < bandRows.length; k++) {
    let r = bandRows[k];
    for (let c = 0; c < cols; c++) {
      prevTouched[r][c] = !!nowTouched[`${r},${c}`];
    }
  }
}

function resetBandLoop() {
  for (let k = 0; k < bandRows.length; k++) {
    let r = bandRows[k];
    for (let c = 0; c < cols; c++) {
      droppedThisLoop[r][c] = false;
      prevTouched[r][c] = false;
    }
  }
  fallingDigits = [];
}


// ------------------------------------------------------------
// falling digits (behind blocks)
// ------------------------------------------------------------
function spawnFallingDigit(gc, gr, txt) {
  fallingDigits.push({
    gc, gr,
    x: gc * cell + cell * 0.5,
    y: gr * cell + cell * 0.5,
    vy: 0,
    txt
  });
}

function updateFallingDigits() {
  textAlign(CENTER, CENTER);
  textSize(cell * 0.65);

  if (mode === 2) fill(0);
  else if (mode === 0) fill("#743014");
  else fill(40);

  noStroke();

  let g = 0.25;
  for (let i = fallingDigits.length - 1; i >= 0; i--) {
    let d = fallingDigits[i];

    d.vy += g;
    d.y += d.vy;

    text(d.txt, d.x, d.y);

    if (d.y > height + cell) {
      fallingDigits.splice(i, 1);
    }
  }

  textAlign(LEFT, TOP);
  textSize(cell * 0.6);
}


// ------------------------------------------------------------
// snapshot reset (R)
// ------------------------------------------------------------
function saveOriginalBlocks() {
  originalBlocksData = blocks.map(b => ({
    gx: b.gx, gy: b.gy, gw: b.gw, gh: b.gh,
    dx: b.dx, dy: b.dy,
    col: b.col?.levels ? b.col.levels.slice() : null
  }));
}

function restoreOriginalBlocks() {
  blocks = originalBlocksData.map(o => {
    let nb = new Block(o.gx, o.gy, o.gw, o.gh);
    nb.dx = o.dx;
    nb.dy = o.dy;
    if (o.col) nb.col = color(o.col[0], o.col[1], o.col[2], o.col[3]);
    return nb;
  });
}


// ------------------------------------------------------------
// CUT MODE
// idea: diagonal is a "knife" absolute zone
// - cells on the diagonal are NEVER drawn (empty zone)
// - when block crosses the diagonal, we split the block into 2 fragments
// - the diagonal-line cells are removed from BOTH fragments (so the cut line stays empty)
// - fragments spread sideways + slowly down, then eventually disappear
// - after some frames, fragment becomes a rectangle again (bounding box)
// ------------------------------------------------------------
function cutBlocksByDiagonal() {
  for (let bi = blocks.length - 1; bi >= 0; bi--) {
    let b = blocks[bi];
    if (b.isFragment && b.isFragment()) continue;

    let hitC = null;
    let hitR = null;

    // check if diagonal (current length diagCount) touches this block area
    for (let i = 0; i < diagCount; i++) {
      let c = i;
      let r = (rows - 1) - i;

      if (c >= b.gx && c < b.gx + b.gw && r >= b.gy && r < b.gy + b.gh) {
        hitC = c;
        hitR = r;
        break;
      }
    }

    if (hitC === null) continue;

    // split into A/B
    let pieces = splitBlockCells(b, hitC, hitR);

    if (pieces.length >= 2) {
      blocks.splice(bi, 1);
      for (let p of pieces) blocks.push(p);
    }
  }
}

function splitBlockCells(b, hitC, hitR) {
  let A = [];
  let B = [];

  for (let rr = 0; rr < b.gh; rr++) {
    for (let cc = 0; cc < b.gw; cc++) {
      let worldC = b.gx + cc;
      let worldR = b.gy + rr;

      // ABSOLUTE ZONE: diagonal cells are removed (so the cut line stays empty)
      if (cutMode && isOnDiagonalCell(worldC, worldR)) continue;

      // split by slope -1 diagonal through (hitC, hitR)
      let side = (worldR - hitR) - (worldC - hitC);

      if (side > 0) A.push({ c: cc, r: rr });
      else if (side < 0) B.push({ c: cc, r: rr });
      // side == 0 is the diagonal line itself (already removed above)
    }
  }

  if (A.length < 2 || B.length < 2) return [];

  let p1 = new Block(b.gx, b.gy, b.gw, b.gh, A);
  let p2 = new Block(b.gx, b.gy, b.gw, b.gh, B);

  p1.col = b.col;
  p2.col = b.col;

  // spread away + drift down
  p1.dx = -3; p1.dy = 1;
  p2.dx =  3; p2.dy = 1;

  // base for fragments
  p1.baseGX = b.gx;
  p1.baseGY = b.gy;
  p2.baseGX = b.gx;
  p2.baseGY = b.gy;

  // small push so it "feels" like it got cut and separated
  p1.gx -= 1;
  p2.gx += 1;

  return [p1, p2];
}

function settleFragmentsToRects() {
  for (let i = blocks.length - 1; i >= 0; i--) {
    let b = blocks[i];
    if (!(b.isFragment && b.isFragment())) continue;
    if (b.age < settleFrames) continue;

    // bounding box in local cell coords
    let minC = 99999, minR = 99999;
    let maxC = -99999, maxR = -99999;

    for (let p of b.cells) {
      minC = min(minC, p.c);
      minR = min(minR, p.r);
      maxC = max(maxC, p.c);
      maxR = max(maxR, p.r);
    }

    let newGX = b.baseGX + minC;
    let newGY = b.baseGY + minR;
    let newGW = maxC - minC + 1;
    let newGH = maxR - minR + 1;

    let nb = new Block(newGX, newGY, newGW, newGH);
    nb.col = b.col;
    nb.dx = b.dx;
    nb.dy = b.dy;

    blocks[i] = nb;
  }
}
