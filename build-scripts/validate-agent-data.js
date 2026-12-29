/**
 * Validates that per-agent data files stay in sync with agents.json.
 *
 * Catches two failure modes that are both valid JSON, invisible in an editor,
 * and silent at runtime - the agent just scores as INCOMPLETE with no
 * breakpoints, which reads like a scoring bug instead of a data typo:
 *
 *   1. An agent entry nested at the wrong level (a sibling of "agents" rather
 *      than inside it). Roxy (1621) shipped this way in agent-breakpoints.json.
 *   2. An agent in agents.json with no entry in a data file at all.
 *
 * Also checks what the import would otherwise hide (BUILD-13):
 *
 *   3. Every agent has a name, element, specialty and level 60 stats. Without
 *      lvl60_stats the transformer does not fail: it falls back to placeholder
 *      stats, so the agent would load with made-up numbers.
 *   4. Every agent's Icon names a portrait in images/agents/.
 *   5. DISC_SET_EQUIPMENT_IDS (constants/disc-set-ids.ts) and the files in
 *      equipment/ list the same disc sets, and each file parses.
 *   6. Every element and specialty code has a name in data-mapping.service.ts.
 *      The app shows an unknown code as Physical or Attack without an error.
 *   7. No two agents share an id, and every entry is an agent object (no null).
 *
 * Runs as part of `npm run build`. Exits non-zero on any problem.
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'src', 'assets', 'data');
const PORTRAIT_DIR = path.join(DATA_DIR, 'images', 'agents');
const EQUIPMENT_DIR = path.join(DATA_DIR, 'equipment');
const DISC_SET_IDS_FILE = path.join(__dirname, '..', 'src', 'app', 'constants', 'disc-set-ids.ts');
const MAPPING_FILE = path.join(__dirname, '..', 'src', 'app', 'services', 'data-mapping.service.ts');

// Codes read as data-transformer.service.ts reads them, checked against the maps in MAPPING_FILE.
const CODE_FIELDS = [
  { field: 'element', map: 'elementMap', fallback: 'Physical', read: (agent) => agent.element?.id ?? agent.element },
  { field: 'specialty', map: 'specialtyMap', fallback: 'Attack', read: (agent) => agent.specialty?.id ?? agent.type },
];

// Files keyed by agent ID inside a single container object.
const AGENT_KEYED_FILES = [
  { file: 'agent-breakpoints.json', container: 'agents', requireFullCoverage: true },
  { file: 'agent-stat-weights.json', container: 'agents', requireFullCoverage: true },
  // Mindscape bonuses only exist for agents that have them, so no coverage rule.
  { file: 'mindscape-stats.json', container: 'mindscapes', requireFullCoverage: false },
];

function readJson(fileName) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, fileName), 'utf8'));
}

const isPositive = (value) => Number.isFinite(value) && value > 0;

const isAgentObject = (entry) => entry !== null && typeof entry === 'object' && !Array.isArray(entry);

const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

/** Portrait file names as stored, so a wrong-case Icon fails here too (/mnt/c and Windows match any case). */
const portraitNames = new Set(fs.readdirSync(PORTRAIT_DIR));

/** Problems in one agents.json record that the import would not report. */
function agentRecordErrors(agent) {
  const label = `agents.json: agent ${agent.id} (${agent.name || 'no name'})`;
  const errors = [];

  // Read as data-transformer.service.ts reads them: element id or plain value, specialty id or type.
  const element = agent.element?.id ?? agent.element;
  const specialty = agent.specialty?.id ?? agent.type;
  if (!agent.name || element == null || specialty == null) {
    errors.push(`${label}: name, element and specialty are required.`);
  }

  // Attack may be 0 (Armorers have no ATK stat); HP and DEF may not.
  const stats = agent.lvl60_stats;
  if (
    !stats ||
    !isPositive(stats.HpMax) ||
    !isPositive(stats.Defence) ||
    !(Number.isFinite(stats.Attack) && stats.Attack >= 0)
  ) {
    errors.push(`${label}: lvl60_stats needs HpMax and Defence above 0 and an Attack of 0 or more.`);
  }

  // The app also accepts a missing Icon and guesses the file from the name; the data always has one.
  const icon = agent.Icon;
  if (typeof icon !== 'string' || icon === '' || icon.startsWith('IconRole')) {
    errors.push(`${label}: Icon must name its portrait in images/agents/.`);
  } else {
    const portrait = icon.endsWith('.webp') ? icon : `${icon}.webp`;
    if (!portraitNames.has(portrait)) {
      errors.push(`${label}: portrait images/agents/${portrait} not found.`);
    }
  }
  return errors;
}

/** DISC_SET_EQUIPMENT_IDS and equipment/*.json must name the same disc sets. */
function discSetErrors() {
  const errors = [];
  const source = stripComments(fs.readFileSync(DISC_SET_IDS_FILE, 'utf8'));
  const list = source.match(/DISC_SET_EQUIPMENT_IDS\s*=\s*\[([^\]]*)\]/);
  if (!list) {
    return ['disc-set-ids.ts: DISC_SET_EQUIPMENT_IDS not found.'];
  }
  const listed = [...list[1].matchAll(/'(\d+)'/g)].map((match) => match[1]);
  const files = fs
    .readdirSync(EQUIPMENT_DIR)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length));

  for (const id of listed.filter((id) => !files.includes(id))) {
    errors.push(`disc-set-ids.ts: disc set ${id} has no equipment/${id}.json.`);
  }
  for (const id of files.filter((id) => !listed.includes(id))) {
    errors.push(`equipment/${id}.json is not in DISC_SET_EQUIPMENT_IDS, so the app never loads it.`);
  }
  for (const id of files) {
    try {
      JSON.parse(fs.readFileSync(path.join(EQUIPMENT_DIR, `${id}.json`), 'utf8'));
    } catch (err) {
      errors.push(`equipment/${id}.json: could not be parsed - ${err.message}`);
    }
  }
  return errors;
}

/** Element and specialty codes with no name in the app's maps. */
function mappingErrors(agents) {
  const source = stripComments(fs.readFileSync(MAPPING_FILE, 'utf8'));
  const errors = [];
  for (const { field, map, fallback, read } of CODE_FIELDS) {
    const body = source.match(new RegExp(`\\b${map}\\b[^=;(]*=\\s*\\{([^}]*)\\}`));
    if (!body) {
      errors.push(`data-mapping.service.ts: ${map} not found.`);
      continue;
    }
    const known = new Set([...body[1].matchAll(/(\d+)\s*:/g)].map((match) => match[1]));
    for (const agent of agents) {
      const code = read(agent);
      if (code != null && !known.has(String(code))) {
        errors.push(
          `agents.json: agent ${agent.id} (${agent.name}): ${field} ${code} is not in ${map} ` +
            `(data-mapping.service.ts), so the app would show it as ${fallback}.`,
        );
      }
    }
  }
  return errors;
}

/** Entries that are not agent objects (null, a number, a string, an array). The other checks skip them. */
function entryErrors(records) {
  const shown = (entry) => {
    const text = JSON.stringify(entry);
    return text.length > 40 ? `${text.slice(0, 40)}...` : text;
  };
  return records.flatMap((entry, index) =>
    isAgentObject(entry) ? [] : [`agents.json: entry ${index} is ${shown(entry)}, not an agent object.`],
  );
}

/** Dexie stores agents by id, so a second record with the same id replaces the first. */
function duplicateIdErrors(agents) {
  const seen = new Set();
  const errors = [];
  for (const agent of agents) {
    const id = String(agent.id);
    if (seen.has(id)) {
      errors.push(`agents.json: agent id ${id} appears more than once.`);
    }
    seen.add(id);
  }
  return errors;
}

/** Problems in one AGENT_KEYED_FILES entry, in this order: parse error, missing container, strays, missing, orphans. */
function agentKeyedFileErrors({ file, container, requireFullCoverage }, agentIds, agentNames) {
  const errors = [];
  let data;
  try {
    data = readJson(file);
  } catch (err) {
    errors.push(`${file}: could not be parsed - ${err.message}`);
    return errors;
  }

  const entries = data[container];
  if (!entries || typeof entries !== 'object') {
    errors.push(`${file}: missing the "${container}" object.`);
    return errors;
  }

  // 1. Entries sitting outside the container object.
  const strays = Object.keys(data).filter((key) => /^\d+$/.test(key));
  for (const stray of strays) {
    const name = agentNames.get(stray) || 'unknown agent';
    errors.push(
      `${file}: entry "${stray}" (${name}) is at the top level of the file ` +
        `instead of inside "${container}", so it will be ignored at runtime. ` +
        `Move it inside the "${container}" object.`,
    );
  }

  // 2. Agents with no entry at all.
  if (requireFullCoverage) {
    const missing = agentIds.filter((id) => !entries[id] && !strays.includes(id));
    for (const id of missing) {
      errors.push(`${file}: no entry for agent ${id} (${agentNames.get(id)}).`);
    }
  }

  // 3. Entries for agents that no longer exist.
  const orphans = Object.keys(entries).filter((id) => !agentIds.includes(id));
  for (const orphan of orphans) {
    errors.push(`${file}: entry "${orphan}" does not match any agent in agents.json.`);
  }
  return errors;
}

function validate() {
  const errors = [];

  const records = readJson('agents.json');
  if (!Array.isArray(records)) {
    errors.push('agents.json: expected a top-level array of agents.');
    return errors;
  }

  const agents = records.filter(isAgentObject);
  errors.push(
    ...entryErrors(records),
    ...agents.flatMap(agentRecordErrors),
    ...mappingErrors(agents),
    ...duplicateIdErrors(agents),
    ...discSetErrors(),
  );

  const agentIds = agents.map((a) => String(a.id));
  const agentNames = new Map(agents.map((a) => [String(a.id), a.name]));

  for (const keyedFile of AGENT_KEYED_FILES) {
    errors.push(...agentKeyedFileErrors(keyedFile, agentIds, agentNames));
  }

  return errors;
}

const errors = validate();

if (errors.length > 0) {
  console.error(`\nAgent data validation failed (${errors.length} problem${errors.length > 1 ? 's' : ''}):\n`);
  for (const error of errors) {
    console.error(`  - ${error}`);
  }
  console.error('');
  process.exit(1);
}

console.log('Agent data validation passed.');
