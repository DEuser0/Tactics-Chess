// ============================================================================
// TACTICS CHESS — game engine (v4)
// Pure logic only: no DOM. Exposed as `Engine` on window (browser) or
// module.exports (Node, for testing).
//
// CHANGELOG vs v3 (major feature expansion requested):
//  - Nuclear Bunkers now grant FULL immunity to an occupant: no damage from
//    ICBMs (direct or blast), normal Missile fire, or any Tank/Artillery/
//    Machine Gunner/Mobile Artillery fire. Only a *direct* ICBM hit clears
//    the bunker itself (unit survives, no wasteland formed); every other
//    attack that hits a bunkered unit just fizzles and the bunker stays.
//    Planes/Airlifted Tanks can no longer move onto or melee a bunker tile
//    that has a unit sheltering in it.
//  - Bunkers can now also be dismantled by an adjacent Engineer (free),
//    in addition to Air Defense (which still builds them for 1 ammo).
//  - Engineers gain a new resource, Machine Parts (+1/turn). Building a
//    trench costs 1 machine part, building an airfield costs 2 (removing
//    either is still free). Two new adjacent-target Engineer abilities:
//    Repair (2 machine parts, restores a damaged friendly Tank to full HP)
//    and Upgrade (3 machine parts, promotes a friendly Artillery into a
//    Mobile Artillery).
//  - New unit: Mobile Artillery (X). Upgraded from Artillery by an
//    Engineer. Moves 2 tiles (vs Artillery's 1). Has its own resource,
//    Shells (+1/turn): a normal shot costs 1 shell and reaches 1-4 tiles
//    (taxicab); a Rocket-Assisted shot costs 3 shells and reaches 1-6.
//  - New combo unit: Airlifted Tank (L). Formed by moving a Tank onto a
//    friendly Plane (or vice versa) — costs 3 fuel off the Plane's tank.
//    Behaves exactly like a Plane (3-tile move, 1 fuel/move, refuels on
//    airfields, only Air Defense/another flyer can harm it) except its
//    ability is Air Drop: deploys the Tank (keeping its damage state) on
//    any adjacent empty tile, while the transport Plane remains behind at
//    the airlifted unit's square.
//  - Planes: Carpet Bomb now costs 2 fuel (was 1) and no longer clears
//    trenches/airfields in its path. Units sheltered in a trench or
//    nuclear bunker now survive a carpet bomb entirely (structure and
//    unit both untouched); everything else in the flight path + landing
//    square is destroyed, friendly fire included. A plane can't land on a
//    tile if doing so would require flattening an occupied bunker.
//  - Airfields now restore 2 fuel/turn (was 1) to any Plane or Airlifted
//    Tank sitting on them, and airfields now cost 2 machine parts to
//    build (the ones units start on are free).
//  - New unit: Mechanized Infantry (N). Deployed by Special Forces'
//    Aerial Assault ability. Moves at tank speed (2 tiles), fights like
//    Infantry, but "destroyed" is softened: any non-nuclear kill against
//    it instead knocks it back down to plain Infantry on the same tile
//    (it doesn't go to the graveyard, doesn't score, attacker holds its
//    ground). A direct ICBM hit or blast still destroys it outright, same
//    as anything else caught in a nuclear strike.
//  - Special Forces gain a new resource, Intel (+1/turn), and two new
//    self-targeted instant abilities: Paratroopers (5 intel — spawns up
//    to 4 Infantry on the empty orthogonal tiles around it) and Aerial
//    Assault (7 intel — spawns up to 2 Mechanized Infantry on the empty
//    orthogonal tiles around it). Phase Move is unchanged.
//
// ASSUMPTIONS MADE TO RESOLVE NEW AMBIGUITY:
//  - Repair/Upgrade use the same 8-directional adjacency as trench/bunker
//    building.
//  - Rocket-Assisted fire uses Mobile Artillery's normal minimum range (1)
//    with its range extended out to 6.
//  - Air Drop's destination must be empty (not wasteland, not occupied);
//    it uses the same 8-directional adjacency as Engineer building.
//    Dropping onto a trench is allowed (trenches only ever blocked planes,
//    never ground vehicles).
//  - Paratroopers/Aerial Assault only ever consider the four strict
//    orthogonal neighbors (up/down/left/right), and fill as many of those
//    as are empty, up to the ability's cap — if fewer slots are open you
//    just get fewer units, but the full intel cost is still spent as long
//    as you had enough to activate it.
//  - An ICBM (direct hit or blast radius) always fully destroys whatever
//    it kills, including Mechanized Infantry — the "falls back to
//    Infantry" softening only applies to conventional weapons fire.
// ============================================================================

const SIZE = 10;

const MOVE_RANGE = { T: 2, P: 3, S: 2, A: 1, M: 1, D: 1, I: 1, E: 1, O: 1, G: 1, R: 1, X: 2, L: 3, N: 2 };
const CAN_MELEE = new Set(['T', 'P', 'S', 'I', 'E', 'O', 'G', 'R', 'L', 'N']);
// (min, max) taxicab firing range for T/A/M/G/D/X (X's normal range; rocket-assisted overrides it).
const FIRE_RANGE = { T: [1, 1], A: [1, 3], M: [2, 6], G: [1, 1], D: [1, 4], X: [1, 4] };
const ROCKET_RANGE = [1, 6];
const NAMES = {
  T: 'Tank', P: 'Plane', S: 'Special Forces', A: 'Artillery',
  M: 'Missile Launcher', D: 'Air Defense', I: 'Infantry',
  E: 'Engineer', O: 'Drone Operator', G: 'Machine Gunner', R: 'Drone',
  X: 'Mobile Artillery', L: 'Airlifted Tank', N: 'Mechanized Infantry',
};
// Point values for scoring. Drones are worth 0 — they're a renewable,
// ammo-funded resource, not a strategic asset in themselves.
const VALUES = { I: 1, E: 2, O: 2, G: 2, T: 5, A: 3, S: 6, D: 10, M: 20, P: 4, R: 0, X: 6, L: 6, N: 2 };

const PLANE_MAX_FUEL = 8;
const AIRLIFT_FUEL_COST = 3;
const CARPET_BOMB_FUEL_COST = 2;

function isPiece(cell) {
  return cell !== null && cell !== 'W' && typeof cell === 'object';
}

function isAirborne(type) {
  return type === 'P' || type === 'L';
}

function makePiece(type, side, damaged = false, ammo = 0, fuel = 0, machineParts = 0, intel = 0, shells = 0) {
  return { type, side, damaged, ammo, fuel, machineParts, intel, shells };
}

function makeBoard() {
  const board = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
  const order = 'TPSAMDASPT';
  const airfield = Array.from({ length: SIZE }, () => Array(SIZE).fill(false));
  for (let c = 0; c < SIZE; c++) {
    const wt = order[c], bt = order[c];
    board[0][c] = wt === 'P' ? makePiece('P', 'white', false, 0, PLANE_MAX_FUEL) : makePiece(wt, 'white');
    board[9][c] = bt === 'P' ? makePiece('P', 'black', false, 0, PLANE_MAX_FUEL) : makePiece(bt, 'black');
    if (wt === 'P') airfield[0][c] = true;
    if (bt === 'P') airfield[9][c] = true;
  }
  for (let c = 0; c < SIZE; c++) {
    board[1][c] = makePiece('I', 'white');
    board[8][c] = makePiece('I', 'black');
  }
  const trench = Array.from({ length: SIZE }, () => Array(SIZE).fill(false));
  const bunker = Array.from({ length: SIZE }, () => Array(SIZE).fill(false));
  return { board, trench, airfield, bunker };
}

function inBounds(r, c) {
  return r >= 0 && r < SIZE && c >= 0 && c < SIZE;
}

function taxicab(r1, c1, r2, c2) {
  return Math.abs(r1 - r2) + Math.abs(c1 - c2);
}

function chebyshev(r1, c1, r2, c2) {
  return Math.max(Math.abs(r1 - r2), Math.abs(c1 - c2));
}

function lineSteps(r1, c1, r2, c2) {
  const dr = r2 - r1, dc = c2 - c1;
  if (dr === 0 && dc === 0) return null;
  if (dr === 0 || dc === 0 || Math.abs(dr) === Math.abs(dc)) return Math.max(Math.abs(dr), Math.abs(dc));
  return null;
}

function pathCells(r1, c1, r2, c2) {
  const steps = lineSteps(r1, c1, r2, c2);
  const dr = Math.sign(r2 - r1), dc = Math.sign(c2 - c1);
  const cells = [];
  for (let i = 1; i < steps; i++) cells.push([r1 + dr * i, c1 + dc * i]);
  return cells;
}

function cloneState(board, trench, airfield, bunker) {
  const b2 = board.map((row) => row.map((cell) => (isPiece(cell) ? { ...cell } : cell)));
  const t2 = trench.map((row) => row.slice());
  const a2 = airfield.map((row) => row.slice());
  const k2 = bunker.map((row) => row.slice());
  return { board: b2, trench: t2, airfield: a2, bunker: k2 };
}

function startTurn(board, side, airfield) {
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const p = board[r][c];
      if (!isPiece(p) || p.side !== side) continue;
      if (p.type === 'M' || p.type === 'O' || p.type === 'D') p.ammo += 1;
      if (p.type === 'E') p.machineParts += 1;
      if (p.type === 'S') p.intel += 1;
      if (p.type === 'X') p.shells += 1;
      if (isAirborne(p.type) && airfield[r][c]) p.fuel = Math.min(PLANE_MAX_FUEL, p.fuel + 2);
    }
  }
}

function checkWin(board) {
  const counts = { white: 0, black: 0 };
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const p = board[r][c];
      if (isPiece(p)) counts[p.side] += 1;
    }
  }
  if (counts.white === 0) return 'black';
  if (counts.black === 0) return 'white';
  return null;
}

function isShieldedByAirDefense(board, r, c, side) {
  const deltas = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (const [dr, dc] of deltas) {
    const nr = r + dr, nc = c + dc;
    if (inBounds(nr, nc)) {
      const cell = board[nr][nc];
      if (isPiece(cell) && cell.type === 'D' && cell.side === side) return true;
    }
  }
  return false;
}

// Ranged-fire resolution only now (melee for Plane/Tank/Drone targets is
// handled directly in landOrMelee, since those now have asymmetric rules
// that don't fit a single melee/ranged toggle any more).
// Returns 'killed' | 'damaged' | 'none'.
function resolveHit(defender, attackerType, melee) {
  if (defender.type === 'P' || defender.type === 'L') {
    // Ranged: only Air Defense (or an ICBM) can touch something airborne.
    if (attackerType === 'D' || attackerType === 'ICBM') return 'killed';
    return 'none';
  }
  if (defender.type === 'R') {
    // Ranged: only Air Defense can touch a drone now.
    if (attackerType === 'D') return 'killed';
    return 'none';
  }
  if (defender.type === 'T') {
    if (attackerType === 'M' || attackerType === 'ICBM') return 'killed';
    return defender.damaged ? 'killed' : 'damaged';
  }
  return 'killed';
}

// Applies the outcome of a ranged hit to the board, handling the
// Mechanized Infantry "falls back to Infantry instead of dying" softening.
function applyRangedResult(board, graveyard, log, r2, c2, target, result, attackerLabel) {
  if (result === 'killed') {
    if (target.type === 'N') {
      board[r2][c2] = makePiece('I', target.side);
      log.push(`Mechanized Infantry at (${r2},${c2}) is knocked out of its vehicle and falls back to Infantry.`);
    } else {
      graveyard.push({ type: target.type, side: target.side });
      board[r2][c2] = null;
      log.push(`Enemy ${NAMES[target.type]} at (${r2},${c2}) was DESTROYED!`);
    }
  } else if (result === 'damaged') {
    target.damaged = true;
    log.push(`Enemy ${NAMES[target.type]} at (${r2},${c2}) is now DAMAGED.`);
  } else {
    log.push(`${attackerLabel} fired but it had no effect on the ${NAMES[target.type]}.`);
  }
}

// Moves `piece` onto (r2,c2), decrementing fuel if it's a Plane/Airlifted Tank.
// Assumes the caller has already fully validated the move/kill.
function relocate(board, piece, r1, c1, r2, c2) {
  board[r2][c2] = piece;
  board[r1][c1] = null;
  if (isAirborne(piece.type)) piece.fuel -= 1;
}

function landOrMelee(board, trench, airfield, bunker, piece, r1, c1, r2, c2, log, graveyard) {
  const target = board[r2][c2];
  if (target === 'W') {
    log.push("CHECK FAILED: that square is wasteland, you can't move there.");
    return false;
  }
  if (isAirborne(piece.type) && bunker[r2][c2] && isPiece(target)) {
    log.push('CHECK FAILED: an occupied nuclear bunker cannot be entered from the air.');
    return false;
  }
  if (isAirborne(piece.type) && trench[r2][c2]) {
    log.push(`${NAMES[piece.type]}s cannot move onto an entrenched tile.`);
    return false;
  }
  if (target === null) {
    relocate(board, piece, r1, c1, r2, c2);
    log.push(`${NAMES[piece.type]} moved to (${r2},${c2}).`);
    return true;
  }
  if (isPiece(target) && target.side === piece.side) {
    log.push('CHECK FAILED: that square is occupied by your own unit.');
    return false;
  }
  if (!CAN_MELEE.has(piece.type)) {
    log.push(`CHECK FAILED: ${NAMES[piece.type]} cannot melee attack.`);
    return false;
  }

  // --- Drone attacker: kamikaze rules (checked before target-type branches) ---
  if (piece.type === 'R') {
    if (isAirborne(target.type)) {
      log.push(`Drone rams at (${r2},${c2}) but airborne units are immune to anything but Air Defense or another flyer.`);
      return true;
    }
    graveyard.push({ type: piece.type, side: piece.side });
    board[r1][c1] = null;
    if (target.type === 'N') {
      board[r2][c2] = makePiece('I', target.side);
      log.push(`Drone rams the enemy Mechanized Infantry at (${r2},${c2}) — the drone is destroyed and the crew bails out as Infantry.`);
    } else {
      graveyard.push({ type: target.type, side: target.side });
      board[r2][c2] = null;
      log.push(`Drone rams the enemy ${NAMES[target.type]} at (${r2},${c2}) — both are destroyed!`);
    }
    return true;
  }

  // --- Airborne target (Plane or Airlifted Tank): only another flyer kills it ---
  if (isAirborne(target.type)) {
    if (isAirborne(piece.type)) {
      graveyard.push({ type: target.type, side: target.side });
      log.push(`Enemy ${NAMES[target.type]} at (${r2},${c2}) was shot down in a dogfight!`);
      relocate(board, piece, r1, c1, r2, c2);
      return true;
    }
    log.push(`${NAMES[piece.type]} attacked the enemy ${NAMES[target.type]}, but airborne units are immune to anything but Air Defense or another flyer.`);
    return true;
  }

  // --- Drone target (attacker isn't a Drone, handled above): only a flyer can kill it ---
  if (target.type === 'R') {
    if (isAirborne(piece.type)) {
      graveyard.push({ type: target.type, side: target.side });
      log.push(`Enemy Drone at (${r2},${c2}) was shot down!`);
      relocate(board, piece, r1, c1, r2, c2);
      return true;
    }
    log.push(`${NAMES[piece.type]} attacked the enemy Drone, but it had no effect (only Air Defense or a flyer can down a drone).`);
    return true;
  }

  // --- Tank target: progressive damage, except Tank/flyer attackers one-shot it ---
  if (target.type === 'T') {
    if (isAirborne(piece.type)) {
      graveyard.push({ type: target.type, side: target.side });
      log.push(`Enemy Tank at (${r2},${c2}) was DESTROYED (air strike)!`);
      relocate(board, piece, r1, c1, r2, c2);
      return true;
    }
    if (piece.type === 'T') {
      graveyard.push({ type: target.type, side: target.side });
      log.push(`Enemy Tank at (${r2},${c2}) was DESTROYED in a tank duel!`);
      relocate(board, piece, r1, c1, r2, c2);
      return true;
    }
    if (target.damaged) {
      graveyard.push({ type: target.type, side: target.side });
      log.push(`Enemy Tank at (${r2},${c2}) was DESTROYED!`);
      relocate(board, piece, r1, c1, r2, c2);
      return true;
    }
    target.damaged = true;
    log.push(`Enemy Tank at (${r2},${c2}) is now DAMAGED (attacker holds its ground).`);
    return true;
  }

  // --- Mechanized Infantry target: knocked back to Infantry instead of dying ---
  if (target.type === 'N') {
    log.push(`Enemy Mechanized Infantry at (${r2},${c2}) is knocked out of its vehicle and falls back to Infantry.`);
    board[r2][c2] = makePiece('I', target.side);
    return true;
  }

  // --- Everyone else dies in one hit to any successful melee ---
  graveyard.push({ type: target.type, side: target.side });
  log.push(`Enemy ${NAMES[target.type]} at (${r2},${c2}) was DESTROYED!`);
  relocate(board, piece, r1, c1, r2, c2);
  return true;
}

function doMove(board, trench, airfield, bunker, side, r1, c1, r2, c2, log, graveyard) {
  const piece = board[r1][c1];
  if (!isPiece(piece)) { log.push('CHECK FAILED: no unit at that square.'); return false; }
  if (piece.side !== side) { log.push("CHECK FAILED: you don't own that unit."); return false; }
  if (isAirborne(piece.type) && piece.fuel <= 0) { log.push(`CHECK FAILED: this ${NAMES[piece.type].toLowerCase()} is out of fuel and grounded.`); return false; }
  const steps = lineSteps(r1, c1, r2, c2);
  if (steps === null) { log.push('CHECK FAILED: movement must be a straight orthogonal or diagonal line.'); return false; }
  if (steps > MOVE_RANGE[piece.type]) {
    log.push(`CHECK FAILED: ${NAMES[piece.type]} can move at most ${MOVE_RANGE[piece.type]} squares.`);
    return false;
  }
  for (const [pr, pc] of pathCells(r1, c1, r2, c2)) {
    if (board[pr][pc] !== null) { log.push(`CHECK FAILED: path is blocked at (${pr},${pc}).`); return false; }
  }

  // --- Airlift: moving a Tank onto a friendly Plane (or vice versa) merges
  // them into an Airlifted Tank, costing 3 fuel off the plane. ---
  const target = board[r2][c2];
  if (isPiece(target) && target.side === side) {
    const isAirliftPair = (piece.type === 'T' && target.type === 'P') || (piece.type === 'P' && target.type === 'T');
    if (isAirliftPair) {
      const plane = piece.type === 'P' ? piece : target;
      const tank = piece.type === 'T' ? piece : target;
      if (plane.fuel < AIRLIFT_FUEL_COST) {
        log.push(`CHECK FAILED: airlift requires ${AIRLIFT_FUEL_COST} fuel on the plane (${plane.fuel}/${AIRLIFT_FUEL_COST}).`);
        return false;
      }
      const newFuel = plane.fuel - AIRLIFT_FUEL_COST;
      board[r1][c1] = null;
      board[r2][c2] = makePiece('L', side, tank.damaged, 0, newFuel);
      log.push(`Tank and Plane combine into an Airlifted Tank at (${r2},${c2})! (${AIRLIFT_FUEL_COST} fuel spent)`);
      return true;
    }
  }

  return landOrMelee(board, trench, airfield, bunker, piece, r1, c1, r2, c2, log, graveyard);
}

function doAbility(board, trench, airfield, bunker, side, r1, c1, r2, c2, extra, log, graveyard) {
  const piece = board[r1][c1];
  if (!isPiece(piece)) { log.push('CHECK FAILED: no unit at that square.'); return false; }
  if (piece.side !== side) { log.push("CHECK FAILED: you don't own that unit."); return false; }

  // --- Plane: Carpet Bomb (only ability) ---
  if (piece.type === 'P') {
    if ((extra || '').toLowerCase() !== 'carpetbomb') {
      log.push('CHECK FAILED: planes can only use Carpet Bomb as an ability.');
      return false;
    }
    if (piece.fuel < CARPET_BOMB_FUEL_COST) {
      log.push(`CHECK FAILED: carpet bomb requires ${CARPET_BOMB_FUEL_COST} fuel (${piece.fuel}/${CARPET_BOMB_FUEL_COST}).`);
      return false;
    }
    const steps = lineSteps(r1, c1, r2, c2);
    if (steps === null) { log.push('CHECK FAILED: carpet bomb runs must follow a straight orthogonal or diagonal line.'); return false; }
    if (steps > MOVE_RANGE.P) { log.push(`CHECK FAILED: carpet bomb range is at most ${MOVE_RANGE.P} squares.`); return false; }
    const target = board[r2][c2];
    if (target === 'W') { log.push("CHECK FAILED: that square is already wasteland, nothing to bomb or land on."); return false; }
    if (trench[r2][c2]) { log.push('CHECK FAILED: planes cannot land on an entrenched tile.'); return false; }
    if (bunker[r2][c2] && isPiece(target)) { log.push('CHECK FAILED: planes cannot land on an occupied nuclear bunker.'); return false; }

    const hitCells = [...pathCells(r1, c1, r2, c2), [r2, c2]];
    let anyHit = false;
    for (const [rr, cc] of hitCells) {
      const cell = board[rr][cc];
      if (!isPiece(cell)) continue;
      if (trench[rr][cc] || bunker[rr][cc]) {
        anyHit = true;
        log.push(`${cell.side} ${NAMES[cell.type]} at (${rr},${cc}) survives the bombing run, sheltered by ${trench[rr][cc] ? 'a trench' : 'a nuclear bunker'}.`);
      } else if (cell.type === 'N') {
        anyHit = true;
        board[rr][cc] = makePiece('I', cell.side);
        log.push(`Carpet bomb knocks out Mechanized Infantry at (${rr},${cc}) — it falls back to Infantry.`);
      } else {
        anyHit = true;
        graveyard.push({ type: cell.type, side: cell.side });
        const friendly = cell.side === side ? ' (friendly fire!)' : '';
        log.push(`Carpet bomb destroys ${cell.side} ${NAMES[cell.type]} at (${rr},${cc})${friendly}.`);
        board[rr][cc] = null;
      }
    }
    if (!anyHit) log.push('Carpet bomb run finds nothing but empty ground.');
    board[r2][c2] = piece;
    board[r1][c1] = null;
    piece.fuel -= CARPET_BOMB_FUEL_COST;
    log.push(`Plane completes its bombing run and lands at (${r2},${c2}). (${CARPET_BOMB_FUEL_COST} fuel spent)`);
    return true;
  }

  // --- Airlifted Tank: Air Drop (only ability) ---
  if (piece.type === 'L') {
    if ((extra || '').toLowerCase() !== 'airdrop') {
      log.push('CHECK FAILED: an airlifted tank can only use Air Drop as an ability.');
      return false;
    }
    if (r1 === r2 && c1 === c2) { log.push('CHECK FAILED: choose an adjacent tile to drop onto, not your own square.'); return false; }
    if (chebyshev(r1, c1, r2, c2) !== 1) { log.push('CHECK FAILED: the tank can only be dropped on an adjacent tile.'); return false; }
    const dest = board[r2][c2];
    if (dest === 'W') { log.push("CHECK FAILED: can't drop a tank onto wasteland."); return false; }
    if (isPiece(dest)) { log.push('CHECK FAILED: the drop tile must be empty.'); return false; }
    board[r2][c2] = makePiece('T', side, piece.damaged);
    board[r1][c1] = makePiece('P', side, false, 0, piece.fuel);
    log.push(`Tank dropped at (${r2},${c2}) — the transport plane continues on at (${r1},${c1}).`);
    return true;
  }

  if (piece.type === 'S') {
    const choice = (extra || '').toLowerCase();

    if (choice === 'paratrooper' || choice === 'aerialassault') {
      if (!(r1 === r2 && c1 === c2)) {
        log.push('CHECK FAILED: this ability targets itself - use the same coordinates twice.');
        return false;
      }
      const cost = choice === 'paratrooper' ? 5 : 7;
      const cap = choice === 'paratrooper' ? 4 : 2;
      const spawnType = choice === 'paratrooper' ? 'I' : 'N';
      if (piece.intel < cost) {
        log.push(`CHECK FAILED: not enough intel (${piece.intel}/${cost}).`);
        return false;
      }
      const deltas = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      let spawned = 0;
      for (const [dr, dc] of deltas) {
        if (spawned >= cap) break;
        const nr = r1 + dr, nc = c1 + dc;
        if (!inBounds(nr, nc)) continue;
        if (board[nr][nc] !== null) continue;
        board[nr][nc] = makePiece(spawnType, side);
        spawned++;
        log.push(`${NAMES[spawnType]} deployed at (${nr},${nc}).`);
      }
      piece.intel -= cost;
      if (spawned === 0) {
        log.push('No open ground around the unit — the drop found nowhere to land.');
      } else {
        log.push(`${choice === 'paratrooper' ? 'Paratrooper drop' : 'Aerial assault'} complete: ${spawned} unit(s) deployed. (${cost} intel spent)`);
      }
      return true;
    }

    const steps = lineSteps(r1, c1, r2, c2);
    if (steps === null) { log.push('CHECK FAILED: movement must be a straight orthogonal or diagonal line.'); return false; }
    if (steps > MOVE_RANGE.S) { log.push('CHECK FAILED: Special Forces can move at most 2 squares.'); return false; }
    // Phase Move ignores everything in the path — friendlies, enemies, and
    // wasteland alike. Only the landing square's own rules matter.
    log.push('Special Forces phase through anything in the way...');
    return landOrMelee(board, trench, airfield, bunker, piece, r1, c1, r2, c2, log, graveyard);
  }

  if (piece.type === 'I') {
    const choice = (extra || '').toUpperCase();
    if (!['E', 'O', 'G'].includes(choice)) {
      log.push('CHECK FAILED: specify a promotion - E (Engineer), O (Drone Operator), or G (Machine Gunner).');
      return false;
    }
    if (!(r1 === r2 && c1 === c2)) {
      log.push('CHECK FAILED: promotion targets itself - use the same coordinates twice.');
      return false;
    }
    const farRow = side === 'white' ? SIZE - 1 : 0;
    if (r1 !== farRow) {
      log.push(`CHECK FAILED: infantry can only promote on the far row (row ${farRow}), like a chess pawn.`);
      return false;
    }
    piece.type = choice;
    log.push(`Infantry at (${r1},${c1}) promoted to ${NAMES[choice]}!`);
    return true;
  }

  if (piece.type === 'E') {
    const structure = (extra || 'trench').toLowerCase();
    if (!['trench', 'airfield', 'bunker', 'repair', 'upgrade'].includes(structure)) {
      log.push('CHECK FAILED: Engineers can build a trench/airfield, clear a bunker, repair a tank, or upgrade artillery.');
      return false;
    }
    if (r1 === r2 && c1 === c2) { log.push('CHECK FAILED: choose an adjacent tile, not your own square.'); return false; }
    if (chebyshev(r1, c1, r2, c2) !== 1) {
      log.push('CHECK FAILED: Engineers can only act on an adjacent tile.');
      return false;
    }

    if (structure === 'repair') {
      const target = board[r2][c2];
      if (!isPiece(target) || target.side !== side || target.type !== 'T') {
        log.push('CHECK FAILED: repair must target an adjacent friendly Tank.');
        return false;
      }
      if (!target.damaged) { log.push('CHECK FAILED: that tank is already at full health.'); return false; }
      if (piece.machineParts < 2) { log.push(`CHECK FAILED: not enough machine parts to repair (${piece.machineParts}/2).`); return false; }
      piece.machineParts -= 2;
      target.damaged = false;
      log.push(`Tank at (${r2},${c2}) repaired to full health. (2 machine parts spent)`);
      return true;
    }

    if (structure === 'upgrade') {
      const target = board[r2][c2];
      if (!isPiece(target) || target.side !== side || target.type !== 'A') {
        log.push('CHECK FAILED: upgrade must target an adjacent friendly Artillery.');
        return false;
      }
      if (piece.machineParts < 3) { log.push(`CHECK FAILED: not enough machine parts to upgrade (${piece.machineParts}/3).`); return false; }
      piece.machineParts -= 3;
      target.type = 'X';
      target.shells = 0;
      log.push(`Artillery at (${r2},${c2}) upgraded to Mobile Artillery! (3 machine parts spent)`);
      return true;
    }

    if (board[r2][c2] === 'W') { log.push("CHECK FAILED: can't act on a wasteland tile."); return false; }

    if (structure === 'bunker') {
      if (!bunker[r2][c2]) { log.push('CHECK FAILED: engineers can only dismantle an existing nuclear bunker.'); return false; }
      bunker[r2][c2] = false;
      log.push(`Nuclear bunker at (${r2},${c2}) dismantled by Engineer.`);
      return true;
    }

    if (structure === 'trench') {
      if (trench[r2][c2]) { trench[r2][c2] = false; log.push(`Trench at (${r2},${c2}) removed.`); return true; }
      if (piece.machineParts < 1) { log.push(`CHECK FAILED: not enough machine parts to build a trench (${piece.machineParts}/1).`); return false; }
      piece.machineParts -= 1;
      trench[r2][c2] = true;
      log.push(`Trench built at (${r2},${c2}). (1 machine part spent)`);
    } else {
      if (airfield[r2][c2]) { airfield[r2][c2] = false; log.push(`Airfield at (${r2},${c2}) removed.`); return true; }
      if (piece.machineParts < 2) { log.push(`CHECK FAILED: not enough machine parts to build an airfield (${piece.machineParts}/2).`); return false; }
      piece.machineParts -= 2;
      airfield[r2][c2] = true;
      log.push(`Airfield built at (${r2},${c2}). (2 machine parts spent)`);
    }
    return true;
  }

  if (piece.type === 'O') {
    if (taxicab(r1, c1, r2, c2) !== 1) { log.push('CHECK FAILED: a drone must be deployed to a tile at distance 1 (orthogonal neighbor).'); return false; }
    if (piece.ammo < 2) { log.push(`CHECK FAILED: not enough drone ammo (${piece.ammo}/2).`); return false; }
    if (board[r2][c2] !== null) { log.push('CHECK FAILED: target tile must be empty.'); return false; }
    let drones = 0, operators = 0;
    for (let rr = 0; rr < SIZE; rr++) {
      for (let cc = 0; cc < SIZE; cc++) {
        const cell = board[rr][cc];
        if (isPiece(cell) && cell.side === side) {
          if (cell.type === 'R') drones++;
          if (cell.type === 'O') operators++;
        }
      }
    }
    if (drones + 1 > 2 * operators) { log.push("CHECK FAILED: drone:operator ratio can't exceed 2:1."); return false; }
    piece.ammo -= 2;
    board[r2][c2] = makePiece('R', side);
    log.push(`Drone deployed at (${r2},${c2})!`);
    return true;
  }

  if (piece.type === 'D') {
    const wantsBunker = (extra || '').toLowerCase() === 'bunker';
    if (wantsBunker) {
      if (r1 === r2 && c1 === c2) { log.push('CHECK FAILED: choose an adjacent tile, not your own square.'); return false; }
      if (chebyshev(r1, c1, r2, c2) !== 1) { log.push('CHECK FAILED: a nuclear bunker must be built on an adjacent tile.'); return false; }
      if (board[r2][c2] === 'W') { log.push("CHECK FAILED: can't build a bunker on wasteland."); return false; }
      if (bunker[r2][c2]) {
        bunker[r2][c2] = false;
        log.push(`Nuclear bunker at (${r2},${c2}) dismantled.`);
        return true;
      }
      if (piece.ammo < 1) { log.push(`CHECK FAILED: not enough ammunition to build a bunker (${piece.ammo}/1).`); return false; }
      piece.ammo -= 1;
      bunker[r2][c2] = true;
      log.push(`Nuclear bunker built at (${r2},${c2}).`);
      return true;
    }

    const [minR, maxR] = FIRE_RANGE.D;
    const dist = taxicab(r1, c1, r2, c2);
    if (!(dist >= minR && dist <= maxR)) {
      log.push(`CHECK FAILED: Air Defense fire range is ${minR}-${maxR} (taxicab).`);
      return false;
    }
    const target = board[r2][c2];
    if (!isPiece(target) || target.side === side || !['P', 'R', 'L'].includes(target.type)) {
      log.push('CHECK FAILED: Air Defense can only target an enemy plane, airlifted tank, or drone.');
      return false;
    }
    const result = resolveHit(target, 'D', false);
    applyRangedResult(board, graveyard, log, r2, c2, target, result, 'Air Defense');
    return true;
  }

  if (piece.type === 'M' && (extra || '').toLowerCase() === 'icbm') {
    if (piece.ammo < 10) { log.push(`CHECK FAILED: not enough ammunition for an ICBM (${piece.ammo}/10).`); return false; }
    const dist = taxicab(r1, c1, r2, c2);
    if (dist <= 1) { log.push("CHECK FAILED: adjacent tiles can't be hit with missiles."); return false; }
    const target = board[r2][c2];
    if (isPiece(target) && target.type === 'D') { log.push('CHECK FAILED: ICBMs cannot directly target Air Defense.'); return false; }
    piece.ammo -= 10;

    if (bunker[r2][c2]) {
      bunker[r2][c2] = false;
      if (isPiece(target)) {
        log.push(`Direct ICBM strike on (${r2},${c2}) is absorbed by the nuclear bunker — the bunker is destroyed but the ${NAMES[target.type]} inside survives!`);
      } else {
        log.push(`Direct ICBM strike destroys an empty nuclear bunker at (${r2},${c2}).`);
      }
      trench[r2][c2] = false;
    } else {
      if (isPiece(target)) {
        graveyard.push({ type: target.type, side: target.side });
        log.push(`ICBM strike destroys ${NAMES[target.type]} at (${r2},${c2})!`);
      }
      board[r2][c2] = 'W';
      trench[r2][c2] = false;
      airfield[r2][c2] = false;
    }

    const killed = [];
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nr = r2 + dr, nc = c2 + dc;
        if (!inBounds(nr, nc)) continue;
        const cell = board[nr][nc];
        if (!isPiece(cell)) continue;
        if (bunker[nr][nc]) { log.push(`  Unit at (${nr},${nc}) is unaffected — sheltered in a nuclear bunker.`); continue; }
        if (cell.type === 'D') { log.push(`  Air Defense at (${nr},${nc}) is immune and survives.`); continue; }
        if (isShieldedByAirDefense(board, nr, nc, cell.side)) {
          log.push(`  Unit at (${nr},${nc}) is shielded by a nearby Air Defense.`);
          continue;
        }
        killed.push([nr, nc, cell]);
      }
    }
    for (const [nr, nc, cell] of killed) {
      board[nr][nc] = null;
      graveyard.push({ type: cell.type, side: cell.side });
      log.push(`  Blast kills ${cell.side} ${NAMES[cell.type]} at (${nr},${nc}).`);
    }
    log.push(`ICBM launched! (${piece.ammo} ammo remaining on this launcher)`);
    return true;
  }

  if (piece.type === 'X') {
    const rocket = (extra || '').toLowerCase() === 'rocket';
    const [minR, maxR] = rocket ? ROCKET_RANGE : FIRE_RANGE.X;
    const dist = taxicab(r1, c1, r2, c2);
    if (!(dist >= minR && dist <= maxR)) {
      log.push(`CHECK FAILED: Mobile Artillery ${rocket ? 'rocket-assisted ' : ''}range is ${minR}-${maxR} (taxicab).`);
      return false;
    }
    const cost = rocket ? 3 : 1;
    if (piece.shells < cost) {
      log.push(`CHECK FAILED: not enough shells (${piece.shells}/${cost}).`);
      return false;
    }
    const target = board[r2][c2];
    if (target === 'W') { log.push('CHECK FAILED: nothing to target there.'); return false; }
    if (isPiece(target) && target.side === side) { log.push("CHECK FAILED: that's your own unit."); return false; }

    if (bunker[r2][c2] && isPiece(target)) {
      piece.shells -= cost;
      log.push(`Shell fired at (${r2},${c2}) but the target is sheltered in a nuclear bunker — no effect. (${cost} shell${cost > 1 ? 's' : ''} spent)`);
      return true;
    }

    if (trench[r2][c2]) {
      trench[r2][c2] = false;
      piece.shells -= cost;
      log.push(`Trench at (${r2},${c2}) destroyed by the attack.`);
      if (isPiece(target)) log.push('The entrenched unit was protected from the blast.');
      return true;
    }

    if (!isPiece(target)) { log.push('CHECK FAILED: no unit at target square.'); return false; }
    const result = resolveHit(target, 'A', false);
    applyRangedResult(board, graveyard, log, r2, c2, target, result, 'Mobile Artillery');
    piece.shells -= cost;
    return true;
  }

  if (['T', 'A', 'M', 'G'].includes(piece.type)) {
    const [minR, maxR] = FIRE_RANGE[piece.type];
    const dist = taxicab(r1, c1, r2, c2);
    if (!(dist >= minR && dist <= maxR)) {
      log.push(`CHECK FAILED: ${NAMES[piece.type]} fire range is ${minR}-${maxR} (taxicab).`);
      return false;
    }
    if (piece.type === 'M' && piece.ammo < 1) {
      log.push('CHECK FAILED: out of ammunition (wait a turn to build more, or skip firing).');
      return false;
    }
    const target = board[r2][c2];
    if (target === 'W') { log.push('CHECK FAILED: nothing to target there.'); return false; }
    if (isPiece(target) && target.side === side) { log.push("CHECK FAILED: that's your own unit."); return false; }

    if (bunker[r2][c2] && isPiece(target)) {
      if (piece.type === 'M') piece.ammo -= 1;
      log.push(`${NAMES[piece.type]} fire has no effect — the target is sheltered in a nuclear bunker.`);
      return true;
    }

    if (trench[r2][c2]) {
      trench[r2][c2] = false;
      log.push(`Trench at (${r2},${c2}) destroyed by the attack.`);
      if (piece.type === 'A' || piece.type === 'M') {
        if (isPiece(target)) log.push('The entrenched unit was protected from the blast.');
        if (piece.type === 'M') piece.ammo -= 1;
        return true;
      }
      if (isPiece(target)) {
        const result = resolveHit(target, piece.type, false);
        applyRangedResult(board, graveyard, log, r2, c2, target, result, NAMES[piece.type]);
      }
      return true;
    }

    if (!isPiece(target)) { log.push('CHECK FAILED: no unit at target square.'); return false; }
    const result = resolveHit(target, piece.type, false);
    applyRangedResult(board, graveyard, log, r2, c2, target, result, NAMES[piece.type]);
    if (piece.type === 'M') piece.ammo -= 1;
    return true;
  }

  log.push('CHECK FAILED: that unit has no usable ability here.');
  return false;
}

function pieceValue(type) {
  return VALUES[type] || 0;
}

function computeScore(board, graveyard, side) {
  let score = 0;
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const cell = board[r][c];
      if (isPiece(cell) && cell.side === side) score += pieceValue(cell.type);
    }
  }
  for (const g of graveyard) {
    if (g.side !== side) score += pieceValue(g.type);
  }
  return score;
}

// Returns the board coordinates of every Drone belonging to `side`, for a UI
// to walk the player through "move your drones first" before their main
// action (drone moves are free and don't end the turn on their own).
function dronesForSide(board, side) {
  const out = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const cell = board[r][c];
      if (isPiece(cell) && cell.side === side && cell.type === 'R') out.push([r, c]);
    }
  }
  return out;
}

// Scans all 100 squares and returns the list of [r,c] targets that would be
// legal for this action, by dry-running doMove/doAbility against a clone.
function computeLegalTargets(board, trench, airfield, bunker, side, r1, c1, isMove, extra) {
  const targets = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const clone = cloneState(board, trench, airfield, bunker);
      const log = [];
      const graveyard = [];
      const ok = isMove
        ? doMove(clone.board, clone.trench, clone.airfield, clone.bunker, side, r1, c1, r, c, log, graveyard)
        : doAbility(clone.board, clone.trench, clone.airfield, clone.bunker, side, r1, c1, r, c, extra, log, graveyard);
      if (ok) targets.push([r, c]);
    }
  }
  return targets;
}

const Engine = {
  SIZE, MOVE_RANGE, CAN_MELEE, FIRE_RANGE, ROCKET_RANGE, NAMES, VALUES, PLANE_MAX_FUEL,
  AIRLIFT_FUEL_COST, CARPET_BOMB_FUEL_COST,
  isPiece, isAirborne, makePiece, makeBoard, inBounds, taxicab, chebyshev,
  lineSteps, pathCells, cloneState, startTurn, checkWin,
  isShieldedByAirDefense, resolveHit, applyRangedResult, landOrMelee, doMove, doAbility,
  pieceValue, computeScore, dronesForSide, computeLegalTargets,
};

if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
if (typeof window !== 'undefined') window.Engine = Engine;
