#!/usr/bin/env node
/**
 * Layered local verification: the three tiers of scripts/verification-catalog.json.
 *
 *   pnpm verify:changed   only the steps the diff since the merge base touches
 *   pnpm verify:quick     every fast, toolchain-free gate (the ubuntu PR jobs, locally)
 *   pnpm verify:full      pre-release: quick + coverage + every native toolchain on
 *                         this host + the lab gates a person attests
 *
 * The step list lives in the catalog, not here, so the GitHub Pages Test Report
 * renders exactly what this runs (scripts/generate-html-report.py, "Verification
 * tiers"). A step whose toolchain or platform is missing is SKIPPED with the
 * reason and never counted as passing; a lab step is MANUAL until --attest.
 *
 * Three rules keep a small edit cheap (docs/testing.md § Keeping local runs short):
 * the changed tier leaves optimized native variants to the pull request's CI, a
 * `heavy` step waits for its turn across worktrees, and a step that already
 * passed on the same content is not run again before a release.
 *
 * Receipts live in coverage/verify/. A selection with omitted checks uses
 * <tier>-partial.json and preserves <tier>.json. `--record` (pre-release
 * tier, clean tree) also writes verification/receipts/<date>-<sha>.json, the file
 * the published report shows as the last pre-release check.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { arch, platform, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalogSource = readFileSync(join(ROOT, 'scripts/verification-catalog.json'));
const CATALOG = JSON.parse(catalogSource.toString('utf8'));
const catalogSha256 = createHash('sha256').update(catalogSource).digest('hex');
const REPORT_DIR = join(ROOT, 'coverage/test-report');
const RECEIPT_DIR = join(ROOT, 'coverage/verify');
const RECORD_DIR = join(ROOT, 'verification/receipts');

// ---------------------------------------------------------------- arguments

const USAGE = `Usage: node scripts/verify.mjs --tier changed|quick|full [options]

  --base <ref>        changed tier: compare against this ref (default: merge base with origin/master)
  --only <ids>        run only these step ids (comma-separated), within the tier
  --skip <ids>        leave these step ids out
  --list              print the tiers and their steps, run nothing
  --dry-run           print what this tier would run here, run nothing
  --with-hosted       changed tier: also run the native variants normally left to pull request CI
  --fresh             ignore earlier passes on the same content (the full tier always does)
  --fail-fast         stop at the first failing step
  --allow-keychain    run steps that are opt-in on macOS (the daemon E2E reads the login Keychain)
  --attest <id>=<pass|fail|skip>[:note]   record a lab step's outcome (repeatable)
  --report            render the Build Health page from this run (coverage/test-report/index.html)
  --record            unfiltered pre-release tier only: write verification/receipts/<date>-<sha>.json
  --allow-dirty       let --record run with uncommitted changes (the receipt says so)`;

function parseArgs(argv) {
  const opts = { tier: null, only: null, skip: new Set(), attest: new Map() };
  const take = (i) => {
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) die(`${argv[i]} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') continue; // `pnpm verify:quick -- --only x` forwards the separator
    if (a === '--tier') opts.tier = take(i++);
    else if (a === '--base') opts.base = take(i++);
    else if (a === '--only') opts.only = new Set(take(i++).split(',').filter(Boolean));
    else if (a === '--skip') for (const id of take(i++).split(',')) opts.skip.add(id);
    else if (a === '--attest') {
      const m = /^([\w-]+)=(pass|fail|skip)(?::(.*))?$/.exec(take(i++));
      if (!m) die('--attest expects <step>=<pass|fail|skip>[:note]');
      opts.attest.set(m[1], { status: m[2], note: m[3] ?? '' });
    } else if (['--list', '--dry-run', '--fail-fast', '--allow-keychain', '--report', '--record', '--allow-dirty', '--with-hosted', '--fresh'].includes(a)) {
      opts[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = true;
    } else if (a === '--help' || a === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else die(`unknown argument ${a}\n\n${USAGE}`);
  }
  return opts;
}

function die(message, code = 2) {
  console.error(`verify: ${message}`);
  process.exit(code);
}

// ---------------------------------------------------------------- helpers

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
const MARK = { pass: paint('32', '✓ pass  '), fail: paint('31', '✗ fail  '), skip: paint('33', '○ skip  '), manual: paint('36', '? manual') };

function git(args, fallback = '') {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).trim();
  } catch {
    return fallback;
  }
}

/** Catalog path globs: `**` crosses directories (`**\/` may match nothing), `*` stays inside one segment. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (c === '*') re += '[^/]*';
    else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function hasCommand(cmd) {
  const probe = process.platform === 'win32' ? spawnSync('where', [cmd], { stdio: 'ignore' }) : spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' });
  return probe.status === 0;
}

/** JAVA_HOME for a JDK of at least `major`, or null. Homebrew openjdk@17 first, as the Android build script does. */
function findJdk(major) {
  const candidates = [];
  if (process.platform === 'darwin') {
    const brew = spawnSync('brew', ['--prefix', `openjdk@${major}`], { encoding: 'utf8' });
    if (brew.status === 0) candidates.push(join(brew.stdout.trim(), 'libexec/openjdk.jdk/Contents/Home'));
  }
  if (process.env.JAVA_HOME) candidates.push(process.env.JAVA_HOME);
  for (const home of candidates) {
    const java = join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    if (!existsSync(java)) continue;
    const out = spawnSync(java, ['-version'], { encoding: 'utf8' });
    const v = Number(/version "(\d+)/.exec(`${out.stderr}${out.stdout}`)?.[1]);
    if (v >= major) return home;
  }
  return null;
}

function duration(ms) {
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

// ---------------------------------------------------------------- selection

function changedFiles(base) {
  // A rename also affects the consumers of the old path. Never treat an
  // unreadable diff as an empty one, or split a quoted/non-ASCII filename.
  const paths = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).split('\0');
  return [...new Set([
    ...paths(['diff', '--no-renames', '--name-only', '-z', `${base}...HEAD`]),
    ...paths(['diff', '--no-renames', '--name-only', '--cached', '-z']),
    ...paths(['ls-files', '--others', '--modified', '--exclude-standard', '-z']),
  ].filter(Boolean))].sort();
}

function resolveBase(explicit) {
  if (explicit) {
    const sha = git(['rev-parse', '--verify', `${explicit}^{commit}`]);
    if (!sha) die(`--base ${explicit} is not a commit`);
    return { ref: explicit, sha };
  }
  for (const ref of ['origin/master', 'master']) {
    const sha = git(['merge-base', 'HEAD', ref]);
    if (sha) return { ref: `merge-base(HEAD, ${ref})`, sha };
  }
  die('no origin/master or master to compare against; pass --base <ref>');
}

export function stepTouched(step, files) {
  if (!step.paths) return true;
  const res = step.paths.map(globToRegExp);
  return files.some((f) => res.some((re) => re.test(f)));
}

/** True when every line of a Swift file sits inside one `#if os(macOS)` block, so no other platform compiles any of it. */
export function macOnlySwift(source) {
  let depth = 0;
  let closed = false;
  let comment = false;
  for (const raw of source.split('\n')) {
    const line = raw.trim();
    if (comment) { comment = !line.includes('*/'); continue; }
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('/*')) { comment = !line.includes('*/'); continue; }
    if (closed) return false;
    if (depth === 0) {
      if (line !== '#if os(macOS)') return false;
      depth = 1;
    } else if (/^#if\b/.test(line)) depth += 1;
    else if (/^#else/.test(line) && depth === 1) return false;
    else if (/^#endif\b/.test(line)) { depth -= 1; closed = depth === 0; }
  }
  return closed;
}

/**
 * How the changed tier treats a step, given the changed files:
 *   null      no changed file reaches it
 *   'run'     run it here
 *   'hosted'  a file reaches it, but only as one more build variant of code
 *             another step already checks; the pull request's CI builds it
 * `paths` stays the CI contract (scripts/product-ci-scope.py). `changed` only
 * narrows the local run and never affects the hosted jobs.
 */
export function changedAction(step, files, isMacOnly = () => false) {
  const rule = step.changed ?? {};
  const except = (rule.except ?? []).map(globToRegExp);
  const reach = files.filter((f) => stepTouched(step, [f]) && !except.some((re) => re.test(f))
    && !(rule.except_mac_only && f.endsWith('.swift') && isMacOnly(f)));
  if (step.paths && !reach.length) return null;
  if (!rule.hosted_unless) return 'run';
  const local = rule.hosted_unless.map(globToRegExp);
  return reach.some((f) => local.some((re) => re.test(f))) ? 'run' : 'hosted';
}

/** A step's long real-time test runs locally only when the diff reaches the code it guards. */
export function skipsSoak(step, files) {
  const local = step.changed?.soak_unless?.map(globToRegExp);
  return Boolean(local) && !files.some((f) => local.some((re) => re.test(f)));
}

/** Requirement check → null when runnable, else the reason it is skipped. */
function unmet(step, opts) {
  const req = step.requires ?? {};
  if (req.platform === 'posix' && process.platform === 'win32') return 'needs a POSIX host';
  if (req.platform && req.platform !== 'posix' && req.platform !== process.platform) {
    return `needs ${req.platform === 'darwin' ? 'macOS' : req.platform === 'win32' ? 'Windows' : req.platform}${step.hosted ? ` (${step.hosted})` : ''}`;
  }
  for (const cmd of req.commands ?? []) if (!hasCommand(cmd)) return `needs ${cmd} on PATH`;
  if (req.jdk && !findJdk(req.jdk)) return `needs JDK ${req.jdk} (brew install openjdk@${req.jdk}, or set JAVA_HOME)`;
  const optIn = step.opt_in;
  if (optIn && optIn.platform === process.platform && !process.env[optIn.env] && !opts.allowKeychain) {
    return `opt-in on this platform: ${optIn.why}`;
  }
  return null;
}

// ---------------------------------------------------------------- builtins

const ESCALATE_TO_WHOLE_SUITE = /^(?:[^/]+\/)*(?:package\.json|tsconfig[^/]*\.json)$|^(?:pnpm-lock\.yaml|pnpm-workspace\.yaml|vitest\.config\.ts|vitest\.e2e\.config\.ts)$/;
const CODE = /\.(?:[cm]?[jt]sx?)$/;
// Basenames too generic to say which test reads them.
const GENERIC = new Set(['README.md', 'index.ts', 'index.js', 'index.html', 'types.ts', 'package.json', 'config.h', 'main.cpp']);

let testFileCache = null;
function availableTestFiles() {
  testFileCache ??= execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '*.test.ts'],
    { cwd: ROOT, encoding: 'utf8' }).split('\0').filter((f) => f && !/^(?:android|apple|tests\/e2e)\//.test(f)
      && lstatSync(join(ROOT, f), { throwIfNoEntry: false })?.isFile());
  return testFileCache;
}

/** The Vitest command for a change, or null when no change is visible to Vitest. */
export function vitestRelatedPlan(files, readTest = (f) => readFileSync(join(ROOT, f), 'utf8')) {
  if (files.some((f) => ESCALATE_TO_WHOLE_SUITE.test(f))) {
    return { args: ['vitest', 'run'], why: 'a package, lockfile, tsconfig or Vitest config changed: whole suite' };
  }
  // Other packages import @agentdeck/shared from its built dist, so Vitest's
  // import graph stops at the package boundary (protocol.ts found 3 files).
  if (files.some((f) => /^shared\/src\/(?!__tests__\/).*\.ts$/.test(f))) {
    return { args: ['vitest', 'run'], why: 'a shared source changed and every package uses it: whole suite' };
  }
  const present = files.filter((f) => existsSync(join(ROOT, f)));
  const code = present.filter((f) => CODE.test(f) && !f.startsWith('android/') && !f.startsWith('apple/') && !f.startsWith('esp32/'));
  // A test that reads a changed vector, fixture, doc, generated mirror or
  // source file at runtime is invisible to the import graph; find it by name.
  const data = present.map((f) => basename(f)).filter((b) => b.length >= 6 && !GENERIC.has(b));
  // The Node wrapper runs unittest discovery by directory. Neither its
  // import graph nor a basename search can identify the Python suite.
  if (files.some((f) => /^hooks\/hermes-(?:tests|agentdeck)\//.test(f))) data.push('hermes-tests');
  const readers = data.length ? availableTestFiles().filter((t) => { const src = readTest(t); return data.some((b) => src.includes(b)); }) : [];
  const targets = [...new Set([...code, ...readers])];
  if (!targets.length) return null;
  return { args: ['vitest', 'related', '--run', '--passWithNoTests', ...targets], why: `${code.length} changed source file(s), ${readers.length} test(s) that read a changed file` };
}

// ---------------------------------------------------------------- reuse

/** `git ls-tree` rows of the checkout as it is now, untracked files included, or null when git cannot say. */
function contentRows() {
  const dir = mkdtempSync(join(tmpdir(), 'agentdeck-verify-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
    const run = (...args) => execFileSync('git', args, { cwd: ROOT, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    // Starting from the real index only saves rehashing; a new repository has none.
    const index = resolve(ROOT, git(['rev-parse', '--git-path', 'index']));
    if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE);
    run('add', '-A');
    return run('ls-tree', '-r', '-z', run('write-tree').trim()).split('\0').filter(Boolean);
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The two keys a pass is stored under. `tree` covers the whole checkout and is
 * all the quick tier accepts. `area` covers the step's own paths: the changed
 * tier would not select the step for any other file, so it may reuse on that.
 */
export function reuseKeys(step, rows, environment) {
  const digest = (selected) => createHash('sha256').update(JSON.stringify([environment, step, selected])).digest('hex');
  const res = step.paths?.map(globToRegExp);
  return { tree: digest(rows), area: digest(res ? rows.filter((r) => res.some((re) => re.test(r.slice(r.indexOf('\t') + 1)))) : rows) };
}

function reuseEnvironment() {
  const read = (p) => { try { return readFileSync(join(ROOT, p), 'utf8'); } catch { return ''; } };
  return createHash('sha256').update([process.version, platform(), arch(), read('scripts/verify.mjs'),
    read('node_modules/.pnpm/lock.yaml')].join('\0')).digest('hex');
}

const REUSE_FILE = join(RECEIPT_DIR, 'passes.json');
function readPasses() {
  try { return JSON.parse(readFileSync(REUSE_FILE, 'utf8')); } catch { return {}; }
}

// ---------------------------------------------------------------- taking turns

/**
 * Whole-machine steps (Xcode, Gradle, PlatformIO, the whole Vitest suite) each
 * use every core. Two worktrees running them together take far longer than one
 * after the other and fail on timeouts, so a heavy step takes a lock in the
 * repository's common git directory. The kernel releases it if the holder dies.
 * The wait is bounded: after it the step runs anyway and says so.
 */
export function slotCommand(lock, seconds, os = process.platform) {
  if (os === 'darwin') return ['lockf', ['-k', '-s', '-t', String(seconds), lock]];
  if (os === 'linux') return ['flock', ['-o', '-E', '75', '-w', String(seconds), lock]];
  return null;
}
const SLOT_BUSY = 75;

function runInSlot(cmd, args, env) {
  const wait = Number(process.env.AGENTDECK_VERIFY_SLOT_WAIT ?? 3600);
  const direct = (waited_ms = 0) => ({ r: spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env }), waited_ms });
  const common = git(['rev-parse', '--git-common-dir']);
  if (!common || !(wait > 0)) return direct();
  const lock = join(resolve(ROOT, common), 'agentdeck-verify.lock');
  const probe = slotCommand(lock, 0);
  if (!probe || !hasCommand(probe[0])) return direct();
  const free = spawnSync(probe[0], [...probe[1], 'true'], { stdio: 'ignore' }).status;
  if (free !== 0 && free !== SLOT_BUSY) return direct(); // cannot lock here (read-only .git): do not block the check
  if (free === SLOT_BUSY) console.log(paint('33', `  Another worktree is running a heavy step. Waiting up to ${duration(wait * 1000)} for it to finish.`));
  const dir = mkdtempSync(join(tmpdir(), 'agentdeck-verify-'));
  const mark = join(dir, 'started');
  try {
    const t0 = Date.now();
    const [locker, lockArgs] = slotCommand(lock, wait);
    // The mark tells "never got the lock" apart from a command that exits 75.
    const r = spawnSync(locker, [...lockArgs, 'sh', '-c', ': > "$0" && exec "$@"', mark, cmd, ...args], { cwd: ROOT, stdio: 'inherit', env });
    if (existsSync(mark)) return { r, waited_ms: Math.max(0, Math.round(statSync(mark).mtimeMs - t0)) };
    if (r.signal) return { r, waited_ms: Date.now() - t0 };
    console.log(paint('33', '  The other heavy step is still running. Continuing without waiting; timings may suffer.'));
    return direct(Date.now() - t0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function hashFiles(paths) {
  const out = new Map();
  for (const p of paths) {
    const abs = join(ROOT, p);
    if (existsSync(abs) && statSync(abs).isFile()) out.set(p, createHash('sha256').update(readFileSync(abs)).digest('hex'));
  }
  return out;
}

function protocolArtifacts() {
  const listed = git(['ls-files', '--cached', '--others', '--exclude-standard', 'generated/protocol', 'shared/src/command-builders.ts']);
  return listed.split('\n').filter(Boolean);
}

// ---------------------------------------------------------------- running

function shell(command, env, heavy = false) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/d', '/s', '/c', command]] : ['sh', ['-c', command]];
  return heavy ? runInSlot(cmd, args, env) : { r: spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env }), waited_ms: 0 };
}

function withReporter(command, suite) {
  // Vitest's JSON reporter feeds the Build Health generator; the default one keeps the console readable.
  if (suite !== 'vitest' && suite !== 'e2e') return command;
  return `${command} --reporter=default --reporter=json --outputFile=${JSON.stringify(join('coverage/test-report', `${suite}.json`))}`;
}

function runStep(step, ctx) {
  const env = { ...process.env, FORCE_COLOR: process.env.FORCE_COLOR ?? (color ? '1' : '0') };
  if (ctx.opts.tier === 'full') env.AGENTDECK_REQUIRE_NATIVE_TLS = '1';
  if (ctx.skipSoak) env.AGENTDECK_SKIP_SOAK = '1';
  if (step.requires?.jdk) env.JAVA_HOME = findJdk(step.requires.jdk);
  if (step.opt_in && ctx.opts.allowKeychain) env[step.opt_in.env] = '1';

  if (step.builtin === 'vitest-related') {
    const plan = vitestRelatedPlan(ctx.files);
    if (!plan) return { status: 'skip', reason: 'no change Vitest can see' };
    console.log(paint('2', `  ${plan.why}`));
    // Paths come from the change set. Pass them as literal argv entries,
    // including names with quotes, spaces and shell metacharacters.
    const whole = plan.args[1] === 'run';
    const args = [
      // Locked and direct runs both set cwd to ROOT. Keep the checkout path out of argv.
      'node_modules/vitest/vitest.mjs', ...plan.args.slice(1),
      '--reporter=default', '--reporter=json', '--outputFile=coverage/test-report/vitest.json',
      // A related run does not take a turn, so it leaves cores for whoever has it.
      ...(whole ? [] : ['--maxWorkers=50%']),
    ];
    const { r, waited_ms } = whole ? runInSlot(process.execPath, args, env)
      : { r: spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit', env }), waited_ms: 0 };
    return r.status === 0 ? { status: 'pass', note: plan.why, waited_ms, whole } : { status: 'fail', reason: `exit ${r.status ?? r.signal}`, note: plan.why, waited_ms };
  }

  if (step.builtin === 'protocol-drift') {
    const before = hashFiles(protocolArtifacts());
    const { r } = shell('pnpm -s generate-protocol', env);
    if (r.status !== 0) return { status: 'fail', reason: `generate-protocol exited ${r.status ?? r.signal}` };
    const after = hashFiles(protocolArtifacts());
    const drift = [...new Set([...before.keys(), ...after.keys()])].filter((p) => before.get(p) !== after.get(p));
    if (!drift.length) return { status: 'pass' };
    console.error(paint('31', `  Protocol artifacts were stale and have now been regenerated:\n    ${drift.join('\n    ')}\n  Review and commit them.`));
    return { status: 'fail', reason: `${drift.length} generated file(s) were out of date` };
  }

  const { r, waited_ms } = shell(withReporter(step.run, step.report_suite), env, step.heavy);
  if (r.signal === 'SIGINT') return { status: 'fail', reason: 'interrupted', interrupted: true, waited_ms };
  return r.status === 0 ? { status: 'pass', waited_ms } : { status: 'fail', reason: `exit ${r.status ?? r.signal}`, waited_ms };
}

// ---------------------------------------------------------------- report

function suiteFromSteps(results, suite) {
  const ran = results.filter((r) => r.report_suite === suite && (r.status === 'pass' || r.status === 'fail'));
  if (!ran.length) {
    const skipped = results.find((r) => r.report_suite === suite);
    return { status: 'not-run', executed: false, note: skipped ? `Skipped by verify: ${skipped.reason ?? 'not selected'}` : 'Not part of this tier' };
  }
  const failed = ran.some((r) => r.status === 'fail');
  return { status: failed ? 'fail' : 'pass', executed: true, note: `verify ${ran.map((r) => r.id).join(', ')}` };
}

function renderReport(receipt, results, receiptPath) {
  const robot = results.find((r) => r.id === 'esp32-robot');
  const metadata = {
    run_profile: `local-${receipt.tier}`,
    suites: {
      vitest: suiteFromSteps(results, 'vitest'),
      e2e: suiteFromSteps(results, 'e2e'),
      android: suiteFromSteps(results, 'android'),
      apple: suiteFromSteps(results, 'apple'),
      robot: { status: 'not-run', executed: false, note: robot?.status === 'manual' ? 'Lab gate: not attested in this run' : robot ? `Attested ${robot.status}${robot.note ? `: ${robot.note}` : ''}` : 'Not part of this tier' },
    },
  };
  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(join(REPORT_DIR, 'run-metadata.json'), JSON.stringify(metadata, null, 2));
  const coverageRan = results.some((r) => r.id === 'vitest-coverage' && (r.status === 'pass' || r.status === 'fail'));
  const androidRan = metadata.suites.android.executed;
  const env = {
    ...process.env,
    BUILD_HEALTH_RECEIPT: receiptPath,
    GITHUB_SHA: receipt.commit,
    // Only this run's artifacts: an older coverage summary or JUnit directory would be reported as today's.
    ...(coverageRan ? {} : { BUILD_HEALTH_COVERAGE_JSON: join(RECEIPT_DIR, 'no-coverage-this-run.json') }),
    ...(androidRan ? {} : { BUILD_HEALTH_ANDROID_DIR: join(RECEIPT_DIR, 'no-android-this-run') }),
  };
  const r = spawnSync('python3', ['scripts/generate-html-report.py'], { cwd: ROOT, stdio: 'inherit', env });
  if (r.status !== 0) console.error(paint('31', 'verify: the Build Health page could not be generated'));
}

// Scope describes which checks were selected. A missing toolchain or a
// pending lab check has an explicit step result, distinct from an omission.
export function executionScope(planned, selected, results, skipped) {
  const ran = new Set(results.map((r) => r.id));
  const omitted = planned.filter((id) => !ran.has(id)).map((id) => ({
    id, reason: selected.includes(id) ? 'stopped early' : skipped.has(id) ? '--skip' : '--only',
  }));
  return { planned, selected, omitted };
}

// ---------------------------------------------------------------- main

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tiers = CATALOG.tiers.map((t) => t.id);

  if (opts.list) {
    for (const tier of CATALOG.tiers) {
      console.log(`\n${paint('1', tier.name)}  ${paint('2', tier.command)}\n  ${tier.when}. ${tier.budget}.`);
      for (const s of CATALOG.steps.filter((x) => x.tiers.includes(tier.id))) {
        const scope = tier.id === 'changed' && s.paths ? paint('2', `  when ${s.paths.slice(0, 3).join(', ')}${s.paths.length > 3 ? ', …' : ''}`) : '';
        console.log(`  ${s.manual ? '?' : '·'} ${s.id.padEnd(17)} ${s.name}${scope}`);
      }
    }
    return 0;
  }

  if (!tiers.includes(opts.tier)) die(`--tier must be one of ${tiers.join(', ')}\n\n${USAGE}`);
  if (opts.record && opts.tier !== 'full') die('--record is only for the pre-release tier (--tier full)');
  const dirty = git(['status', '--porcelain']) !== '';
  if (opts.record && dirty && !opts.allowDirty) die('--record needs a clean tree, so the receipt describes a commit; commit first or pass --allow-dirty');
  const known = new Set(CATALOG.steps.map((s) => s.id));
  for (const id of [...(opts.only ?? []), ...opts.skip, ...opts.attest.keys()]) if (!known.has(id)) die(`unknown step id ${id}`);

  const tier = CATALOG.tiers.find((t) => t.id === opts.tier);
  let steps = CATALOG.steps.filter((s) => s.tiers.includes(tier.id));
  let base = null;
  let files = [];
  const notAffected = [];
  const hosted = [];
  if (tier.id === 'changed') {
    base = resolveBase(opts.base);
    files = changedFiles(base.sha);
    // Both sides of the diff count: wrapping a shared type in #if removes it elsewhere.
    const macOnly = new Map();
    const isMacOnly = (f) => {
      if (!macOnly.has(f)) {
        const before = git(['show', `${base.sha}:${f}`], null);
        const now = existsSync(join(ROOT, f)) ? readFileSync(join(ROOT, f), 'utf8') : null;
        const sides = [before, now].filter((x) => x !== null);
        macOnly.set(f, sides.length > 0 && sides.every(macOnlySwift));
      }
      return macOnly.get(f);
    };
    const touched = new Set();
    for (const s of steps) {
      const action = changedAction(s, files, isMacOnly);
      if (action === 'run' || (action && opts.withHosted)) touched.add(s.id);
      else if (action === 'hosted') hosted.push(s.id);
    }
    // Include a selected step's prerequisites.
    for (const s of steps) if (touched.has(s.id)) for (const n of s.needs ?? []) touched.add(n);
    for (const s of steps) if (!touched.has(s.id) && !hosted.includes(s.id)) notAffected.push(s.id);
    steps = steps.filter((s) => touched.has(s.id));
  }
  const planned = steps.map((s) => s.id);
  if (opts.only) steps = steps.filter((s) => opts.only.has(s.id));
  steps = steps.filter((s) => !opts.skip.has(s.id));

  if (opts.record && steps.length !== planned.length) die('--record requires every full-tier step. Run a selection without --record.');
  const commit = git(['rev-parse', 'HEAD'], 'unknown');
  console.log(`${paint('1', tier.name)} · ${commit.slice(0, 7)}${dirty ? ' (uncommitted changes)' : ''}`);
  if (base) console.log(paint('2', `  ${files.length} file(s) changed since ${base.ref} = ${base.sha.slice(0, 7)}`));
  if (tier.id === 'changed' && !files.length) console.log('  Nothing changed: nothing to verify.');

  if (opts.dryRun) {
    for (const s of steps) {
      const why = s.manual ? 'manual (lab)' : unmet(s, opts);
      console.log(`  ${why ? MARK[s.manual ? 'manual' : 'skip'] : '· run    '} ${s.id.padEnd(17)} ${why ?? s.run ?? s.builtin}`);
    }
    if (hosted.length) console.log(paint('33', `  Left to pull request CI: ${hosted.join(', ')}`));
    if (notAffected.length) console.log(paint('2', `  Not affected: ${notAffected.join(', ')}`));
    return 0;
  }

  if (opts.report) for (const f of ['vitest.json', 'e2e.json']) rmSync(join(REPORT_DIR, f), { force: true });
  const started = Date.now();
  const results = [];
  // Release evidence is always a fresh run, and so is a report built from this run's artifacts.
  const rows = tier.id === 'full' ? null : contentRows();
  const environment = rows && reuseEnvironment();
  // Which tests are related depends on what the change is compared against.
  const keysFor = (step) => rows && reuseKeys(step, rows, step.builtin === 'vitest-related' ? `${environment} ${base.sha}`
    : withoutSoak(step) ? `${environment} no soak` : environment);
  const passes = rows && !opts.fresh && !opts.report ? readPasses() : {};
  const fresh = new Map();
  const withoutSoak = (step) => tier.id === 'changed' && !opts.withHosted && skipsSoak(step, files);
  const accepted = tier.id === 'changed' ? ['tree', 'area'] : ['tree'];
  for (const step of steps) {
    const row = { id: step.id, gate: step.gate, name: step.name, report_suite: step.report_suite };
    if (step.manual) {
      const a = opts.attest.get(step.id);
      results.push({ ...row, status: a ? a.status : 'manual', attested: Boolean(a), note: a?.note || undefined, reason: a ? undefined : 'lab gate, not attested' });
      continue;
    }
    const failedNeed = (step.needs ?? []).find((n) => results.some((r) => r.id === n && r.status === 'fail'));
    const reason = failedNeed ? `needs ${failedNeed}, which failed` : unmet(step, opts);
    if (reason) {
      console.log(`\n${MARK.skip} ${paint('1', step.name)} ${paint('2', `(${step.id}): ${reason}`)}`);
      results.push({ ...row, status: 'skip', reason });
      continue;
    }
    const keys = keysFor(step);
    // `build` writes dist, which the content key cannot see.
    const earlier = step.id !== 'build' && keys && accepted.some((k) => passes[step.id]?.[k] === keys[k]) ? passes[step.id] : null;
    if (earlier) {
      console.log(`\n${MARK.pass} ${paint('1', step.name)} ${paint('2', `(${step.id}): already passed on this content at ${earlier.at}`)}`);
      results.push({ ...row, status: 'pass', reused_from: earlier.at, note: `already passed on this content at ${earlier.at}` });
      continue;
    }
    console.log(`\n${paint('1', `▶ ${step.name}`)} ${paint('2', `(${step.id})`)}`);
    const t0 = Date.now();
    const { whole, waited_ms, ...out } = runStep(step, { opts, files, skipSoak: withoutSoak(step) });
    if (withoutSoak(step)) out.note = 'long connection test left to pull request CI';
    results.push({ ...row, ...out, interrupted: undefined, duration_ms: Date.now() - t0 - (waited_ms ?? 0), ...(waited_ms > 1000 ? { waited_ms } : {}) });
    if (out.status === 'pass' && keys) fresh.set(step.id, step);
    // A changed run that escalated to the whole suite is the quick tier's vitest step.
    if (whole && out.status === 'pass' && keys) fresh.set('vitest', CATALOG.steps.find((s) => s.id === 'vitest'));
    if (out.interrupted) break;
    if (out.status === 'fail' && opts.failFast) break;
  }

  // A pass is only about this content if nobody edited the checkout meanwhile.
  if (fresh.size && JSON.stringify(contentRows()) === JSON.stringify(rows)) {
    const at = new Date().toISOString();
    const saved = readPasses();
    for (const [id, step] of fresh) if (step) saved[id] = { ...keysFor(step), at };
    mkdirSync(RECEIPT_DIR, { recursive: true });
    writeFileSync(REUSE_FILE, `${JSON.stringify(saved, null, 2)}\n`);
  }

  const failed = results.filter((r) => r.status === 'fail');
  const manual = results.filter((r) => r.status === 'manual');
  const scope = executionScope(planned, steps.map((s) => s.id), results, opts.skip);
  const result = failed.length ? 'fail' : scope.omitted.length ? 'partial'
    : results.some((r) => r.status !== 'pass') ? 'incomplete' : 'pass';
  const receipt = {
    schema: 2,
    catalog_sha256: catalogSha256,
    scope,
    tier: tier.id,
    started_at: new Date(started).toISOString(),
    finished_at: new Date().toISOString(),
    duration_ms: Date.now() - started,
    commit,
    branch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
    dirty,
    ...(base ? { base: base.sha, changed_files: files.length, not_affected: notAffected, left_to_ci: hosted } : {}),
    host: { platform: platform(), arch: arch(), node: process.version },
    result,
    steps: results.map(({ report_suite, ...r }) => r),
  };
  mkdirSync(RECEIPT_DIR, { recursive: true });
  const receiptPath = join(RECEIPT_DIR, `${tier.id}${scope.omitted.length ? '-partial' : ''}.json`);
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);

  console.log(`\n${paint('1', `${tier.name}: ${result.toUpperCase()}`)} in ${duration(receipt.duration_ms)}`);
  for (const r of results) {
    console.log(`  ${MARK[r.status]} ${r.id.padEnd(17)} ${r.duration_ms !== undefined ? duration(r.duration_ms).padStart(9) : ''.padStart(9)}  ${paint('2', [r.reason ?? r.note, r.waited_ms && `after waiting ${duration(r.waited_ms)} for its turn`].filter(Boolean).join('; '))}`);
  }
  if (hosted.length) console.log(paint('33', `  Not run here, left to pull request CI: ${hosted.join(', ')} (--with-hosted runs them)`));
  if (notAffected.length) console.log(paint('2', `  Not affected by this change: ${notAffected.join(', ')}`));
  for (const { id, reason } of scope.omitted) console.log(paint('2', `  Omitted: ${id} (${reason})`));
  if (manual.length) console.log(paint('36', `  Lab gates not attested: ${manual.map((r) => r.id).join(', ')}. See pnpm verify:full --list.`));
  console.log(paint('2', `  Receipt: ${receiptPath.replace(`${ROOT}/`, '')}`));

  if (opts.report) renderReport(receipt, results, receiptPath);
  if (opts.record && scope.omitted.length) {
    console.error('verify: incomplete step selection, no pre-release record written');
    return 1;
  }
  if (opts.record) {
    mkdirSync(RECORD_DIR, { recursive: true });
    const recorded = join(RECORD_DIR, `${receipt.finished_at.slice(0, 10)}-${commit.slice(0, 7)}.json`);
    writeFileSync(recorded, `${JSON.stringify({ ...receipt, branch: undefined }, null, 2)}\n`);
    console.log(paint('1', `  Recorded ${recorded.replace(`${ROOT}/`, '')}. Commit it so the Test Report shows this pre-release check.`));
  }
  return failed.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}

