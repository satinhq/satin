#!/usr/bin/env node
/**
 * Real Apple WebKit (macOS WKWebView) verification for Satin's non-damage yielding policy and
 * strict capture-window damage check (`preparePolicy.ts`).
 *
 * Manual macOS verification check (`pnpm --filter @satinhq/kit verify:offscreen-webkit`).
 * Requires macOS, `swiftc`, and a GUI login session (not CI).
 *
 * Verifies in real Apple WebKit using SSR-rendered Satin `<List>` / `<Section>` markup and
 * the built `@satinhq/kit` stylesheet (`dist/styles.css`), classifying AFTER each mutation:
 *   1. DOM damage (`PREPARE_POLICY['dom-damage']`) is ALWAYS `urgent` (atomic, never yields)
 *      across real Satin `<List>` / `<Section>` markup (plain, insetGrouped, and app-CSS shapes
 *      such as `w-fit mx-auto`, `:has()`, Tailwind `group-has`, and header badges).
 *   2. `isStrictCaptureWindowDamage` matches the strict predicate before chunking with zero
 *      disagreements across:
 *      - Real Satin `<List>` (recapture = `true`, preserving WebKit `0px/0px` strictness),
 *      - Static normal-flow below-window block (skip = `false`, so an always-`true` function FAILS),
 *      - 500 seeded randomized WebKit DOMs exercising both skip (`false`) and recapture (`true`).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

if (process.platform !== 'darwin') {
  console.error('verify-offscreen-webkit requires macOS (WKWebView).')
  process.exit(1)
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const kitRoot = path.resolve(scriptDir, '..')
const swiftSource = path.join(scriptDir, 'verify-offscreen-webkit.swift')
const policyEntry = path.join(kitRoot, 'src/glass/webgpu/preparePolicy.ts')
const prepareEntry = path.join(kitRoot, 'src/glass/webgpu/productionPrepare.ts')
const stylesCssPath = path.join(kitRoot, 'dist/styles.css')
const distIndexPath = path.join(kitRoot, 'dist/index.js')

if (!fs.existsSync(stylesCssPath) || !fs.existsSync(distIndexPath)) {
  console.error('Missing packages/kit/dist — run `pnpm --filter @satinhq/kit build` first.')
  process.exit(1)
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'satin-offscreen-wk-'))
fs.symlinkSync(path.join(kitRoot, 'node_modules'), path.join(workDir, 'node_modules'), 'dir')

async function renderRealSatinMarkup() {
  const React = (await import('react')).default
  const { renderToStaticMarkup } = await import('react-dom/server')
  await build({
    configFile: false,
    logLevel: 'silent',
    root: kitRoot,
    build: {
      ssr: distIndexPath,
      outDir: path.join(workDir, 'kit-ssr'),
      emptyOutDir: true,
      rollupOptions: {
        external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client', 'react-dom/server'],
        output: { format: 'es', entryFileNames: 'kit.mjs' },
      },
    },
    ssr: { noExternal: [/^(?!react|react-dom).*/] },
  })
  const { List, Section, Text } = await import(path.join(workDir, 'kit-ssr/kit.mjs'))
  const h = React.createElement
  const rows = n =>
    Array.from({ length: n }, (_, i) =>
      h('span', { key: i, className: 'app-cell r' + i }, h(Text, null, 'Song ' + i)),
    )
  const header = h(
    'span',
    { className: 'app-hdr' },
    'Recently Added',
    h('span', { key: 'badge', className: 'hdr-badge' }, 'NEW'),
  )
  return {
    plain: renderToStaticMarkup(
      h(
        List,
        { listStyle: 'plain', className: 'app-list' },
        h(Section, { className: 'app-section', header }, rows(36)),
      ),
    ),
    insetGrouped: renderToStaticMarkup(
      h(
        List,
        { listStyle: 'insetGrouped', className: 'app-list' },
        h(Section, { className: 'app-section', header }, rows(36)),
      ),
    ),
  }
}

function buildCasesJs(markup, stylesCss) {
  return `
const REAL_STYLES = ${JSON.stringify(stylesCss)};
const REAL_MARKUP = ${JSON.stringify(markup)};

// Verbatim strict damageSource \`changes\` predicate before chunking, for real-WebKit differential verification.
function referenceStrictDamageBeforeChunking(target, host, windowBottom, removed, boxes, styles) {
  const element = target instanceof Element ? target : target.parentElement;
  if (removed || !element || element.contains(host) || windowBottom === undefined) return true;
  const box = node => { let r = boxes.get(node); if (!r) { r = node.getBoundingClientRect(); boxes.set(node, r); } return r; };
  const style = node => { let v = styles.get(node); if (!v) { v = getComputedStyle(node); styles.set(node, v); } return v; };
  try {
    const hostRect = box(host);
    const below = node => {
      const rect = box(node);
      const top = rect.top - hostRect.top + host.scrollTop;
      return [rect.top, rect.left, rect.width, rect.height, top, windowBottom].every(Number.isFinite) &&
        rect.width > 0 && rect.height > 0 && top >= windowBottom;
    };
    if (!below(element)) return true;
    for (let node = element; node; node = node.parentElement) {
      const value = style(node);
      const display = value.display;
      const flex = display === 'flex' || display === 'inline-flex';
      const positioned = !['', 'static'].includes(value.position) && !(
        value.position === 'relative' && ['', 'auto'].includes(value.top) && ['', 'auto'].includes(value.bottom)
      );
      const normal = ['block', 'flow-root', 'list-item', 'inline', 'inline-block'].includes(display);
      if (
        (!normal && !flex) ||
        (flex && (value.flexDirection !== 'column' || !['', 'normal', 'start', 'flex-start'].includes(value.justifyContent) || !['', 'nowrap'].includes(value.flexWrap))) ||
        positioned ||
        !['', 'normal', 'start', 'flex-start'].includes(value.alignContent) ||
        !['', 'none'].includes(value.transform) ||
        !['', 'none'].includes(value.float) ||
        !['', 'auto', '1'].includes(value.columnCount) ||
        !['', 'auto'].includes(value.columnWidth) ||
        !['', 'horizontal-tb'].includes(value.writingMode) ||
        !['', '0'].includes(value.order) ||
        !['', 'none'].includes(value.boxShadow) ||
        !['', 'none'].includes(value.textShadow) ||
        !['', 'none'].includes(value.filter)
      ) return true;
      if (flex) {
        for (const child of node.children) {
          const childStyle = style(child);
          if (!['', '0'].includes(childStyle.flexGrow) || !['0'].includes(childStyle.flexShrink)) return true;
        }
      }
      for (const pseudo of ['::before', '::after']) {
        const content = getComputedStyle(node, pseudo).content;
        if (!['', 'none', 'normal'].includes(content)) return true;
      }
      if (node === host) break;
    }
    for (const descendant of element.querySelectorAll('*')) {
      const value = style(descendant);
      if (
        !below(descendant) ||
        !['', 'static'].includes(value.position) ||
        !['', 'none'].includes(value.transform) ||
        !['', 'none'].includes(value.boxShadow) ||
        !['', 'none'].includes(value.textShadow) ||
        !['', 'none'].includes(value.filter)
      ) return true;
    }
    return false;
  } catch {
    return true;
  }
}

function mountRealSatin(variant, extraCss = '') {
  document.head.querySelectorAll('style.satin-test-style').forEach(el => el.remove());
  const baseStyle = document.createElement('style');
  baseStyle.className = 'satin-test-style';
  baseStyle.textContent = REAL_STYLES + '\\n' + extraCss;
  document.head.appendChild(baseStyle);

  document.body.innerHTML = '';
  const root = document.createElement('div');
  root.setAttribute('data-satin-root', '');
  root.style.cssText = 'height:100vh;width:100%;overflow:hidden;';
  root.innerHTML = REAL_MARKUP[variant];
  const host = root.querySelector('[data-satin-list]');
  host.setAttribute('data-satin-scroll', 'songs');
  host.style.height = '100vh';
  host.style.overflowY = 'auto';
  document.body.appendChild(root);
  const rows = host.querySelectorAll('[data-satin-section-item]');
  const target = rows[26]; // wholly below 844 + 128 = 972
  return { host, target };
}

function mountStaticBlockHost() {
  document.head.querySelectorAll('style.satin-test-style').forEach(el => el.remove());
  document.body.innerHTML = '';
  const host = document.createElement('div');
  host.style.cssText = 'position:static;display:block;height:844px;overflow-y:auto;';
  for (let i = 0; i < 30; i++) {
    const row = document.createElement('div');
    row.className = 'srow-' + i;
    row.style.cssText = 'position:static;display:block;height:60px;background:' + (i % 2 ? '#eee' : '#fff') + ';';
    row.textContent = 'Static Row ' + i;
    host.appendChild(row);
  }
  document.body.appendChild(host);
  return { host, target: host.querySelector('.srow-22') }; // top = 1320 >= 1000
}

window.CASES = {
  'real-satin-plain-dom-damage-atomic': () => {
    const { host, target } = mountRealSatin('plain');
    return {
      host,
      target,
      windowBottom: 1000,
      mutate: () => {
        const b = document.createElement('b');
        b.textContent = ' Updated';
        target.appendChild(b);
      },
    };
  },
  'real-satin-fit-content-mx-auto-atomic': () => {
    const { host, target } = mountRealSatin(
      'insetGrouped',
      '.app-section{width:fit-content;margin-inline:auto;}',
    );
    return {
      host,
      target,
      windowBottom: 1000,
      mutate: () => {
        const span = document.createElement('span');
        span.textContent = ' A very wide song title that widens the centered fit-content section across the viewport';
        target.appendChild(span);
      },
    };
  },
  'real-satin-has-rule-atomic': () => {
    const { host, target } = mountRealSatin(
      'plain',
      '[data-satin-list-section]:has(b) [data-satin-section-item]:first-child{background:#ff3b30 !important;}',
    );
    return {
      host,
      target,
      windowBottom: 1000,
      mutate: () => {
        const b = document.createElement('b');
        b.textContent = '!';
        target.appendChild(b);
      },
    };
  },
  'real-satin-header-badge-atomic': () => {
    const { host, target } = mountRealSatin(
      'insetGrouped',
      '.app-section{position:relative;} .hdr-badge{position:absolute;top:30%;right:12px;background:#0a84ff;color:#fff;padding:2px 6px;}',
    );
    return {
      host,
      target,
      windowBottom: 1000,
      mutate: () => {
        const d = document.createElement('div');
        d.style.height = '400px';
        target.appendChild(d);
      },
    };
  },
  'static-below-window-skip-false': () => {
    const { host, target } = mountStaticBlockHost();
    return {
      host,
      target,
      windowBottom: 1000,
      mutate: () => {
        const d = document.createElement('div');
        d.style.cssText = 'position:static;display:block;height:40px;';
        target.appendChild(d);
      },
    };
  },
  'strict-differential-500': () => {
    const { host, target } = mountStaticBlockHost();
    return {
      host,
      target,
      windowBottom: 1000,
      isDifferential: true,
      mutate: () => {},
    };
  },
};

let cur = null;
let curName = '';
window.setupCase = name => {
  curName = name;
  cur = window.CASES[name]();
  return JSON.stringify({ name, stage: 'setup' });
};

function runDifferential500() {
  const P = {
    display: ['block','block','block','block','flex','inline','inline-block','flow-root','list-item','grid'],
    position: ['static','static','static','static','relative','relative','absolute'],
    top: ['','','auto','0px','4px'],
    bottom: ['','','auto','0px'],
    flexDirection: ['column','column','row','column-reverse'],
    justifyContent: ['','flex-start','center','normal'],
    transform: ['','','','none','translateY(2px)'],
    boxShadow: ['','','','none','0 1px 2px red'],
    filter: ['','','','none','blur(1px)'],
    height: ['40px','60px','120px'],
  };
  let seed = 42;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) / 16777216; };
  const pick = a => a[Math.floor(rnd() * a.length)];
  let mismatches = 0, skips = 0, recaptures = 0;
  document.head.querySelectorAll('style.satin-test-style').forEach(el => el.remove());
  for (let i = 0; i < 500; i++) {
    document.body.innerHTML = '';
    const host = document.createElement('div');
    host.style.cssText = 'position:' + pick(P.position) + ';top:' + pick(P.top) + ';bottom:' + pick(P.bottom) + ';display:block;height:844px;overflow:auto;';
    const spacer = document.createElement('div');
    spacer.style.cssText = 'position:static;display:block;height:' + (rnd() < 0.75 ? 1100 : 200) + 'px;';
    const wrap = document.createElement('div');
    const disp = pick(P.display);
    wrap.style.cssText = 'position:' + pick(P.position) + ';top:' + pick(P.top) + ';bottom:' + pick(P.bottom) + ';display:' + disp +
      (disp === 'flex' ? ';flex-direction:' + pick(P.flexDirection) + ';justify-content:' + pick(P.justifyContent) : '') +
      ';transform:' + pick(P.transform) + ';box-shadow:' + pick(P.boxShadow) + ';filter:' + pick(P.filter) + ';';
    const leaf = document.createElement('div');
    leaf.style.cssText = 'position:' + pick(P.position) + ';top:' + pick(P.top) + ';display:block;height:' + pick(P.height) + ';';
    leaf.textContent = 'x';
    wrap.appendChild(leaf);
    host.append(spacer, wrap);
    document.body.appendChild(host);
    const removed = rnd() < 0.05;
    const wb = rnd() < 0.05 ? undefined : 1000;
    const actual = window.PreparePolicy.isStrictCaptureWindowDamage(leaf, host, wb, removed, new Map(), new Map());
    const expected = referenceStrictDamageBeforeChunking(leaf, host, wb, removed, new Map(), new Map());
    if (actual !== expected) mismatches++;
    if (actual) recaptures++; else skips++;
  }
  return { total: 500, mismatches, skips, recaptures };
}

window.mutateCase = () => {
  cur.mutate();
  // Force layout after mutation so classification runs post-mutation, matching production damageSource.
  const rect = cur.target.getBoundingClientRect();
  const hostRect = cur.host.getBoundingClientRect();
  const policyUrgency = window.PreparePolicy.PREPARE_POLICY['dom-damage'].urgency;
  const strictActual = window.PreparePolicy.isStrictCaptureWindowDamage(
    cur.target,
    cur.host,
    cur.windowBottom,
    false,
    new Map(),
    new Map(),
  );
  const strictExpected = referenceStrictDamageBeforeChunking(
    cur.target,
    cur.host,
    cur.windowBottom,
    false,
    new Map(),
    new Map(),
  );
  // Exercise production's real backgroundYieldBlockReason with domDamaged populated by strictActual.
  const domDamaged = new Set();
  if (strictActual) domDamaged.add('plane-1');
  const yieldBlockReason = window.PreparePolicy.backgroundYieldBlockReason({ domDamaged });
  const diff500 = cur.isDifferential ? runDifferential500() : null;
  return JSON.stringify({
    name: curName,
    stage: 'post-mutation',
    targetTop: Math.round(rect.top * 10) / 10,
    hostTop: Math.round(hostRect.top * 10) / 10,
    domDamageUrgency: policyUrgency,
    yieldBlockReason: yieldBlockReason ?? null,
    strictActual,
    strictExpected,
    diff500,
  });
};
`
}

async function main() {
  try {
    const markup = await renderRealSatinMarkup()
    const stylesCss = fs.readFileSync(stylesCssPath, 'utf8')
    const entryFile = path.join(workDir, 'entry.ts')
    fs.writeFileSync(
      entryFile,
      `import { PREPARE_POLICY, isStrictCaptureWindowDamage } from ${JSON.stringify(policyEntry)};\nimport { backgroundYieldBlockReason } from ${JSON.stringify(prepareEntry)};\n(window as unknown as Record<string, unknown>).PreparePolicy = { PREPARE_POLICY, isStrictCaptureWindowDamage, backgroundYieldBlockReason };\n`,
    )
    await build({
      configFile: false,
      logLevel: 'silent',
      root: kitRoot,
      build: {
        outDir: workDir,
        emptyOutDir: false,
        lib: {
          entry: entryFile,
          name: 'PreparePolicyBundle',
          formats: ['iife'],
          fileName: () => 'pp.js',
        },
        minify: false,
      },
    })
    fs.writeFileSync(path.join(workDir, 'cases.js'), buildCasesJs(markup, stylesCss))
    const bin = path.join(workDir, 'wk-runner')
    execFileSync('swiftc', ['-O', swiftSource, '-o', bin], { stdio: 'inherit' })

    const caseNames = [
      'real-satin-plain-dom-damage-atomic',
      'real-satin-fit-content-mx-auto-atomic',
      'real-satin-has-rule-atomic',
      'real-satin-header-badge-atomic',
      'static-below-window-skip-false',
      'strict-differential-500',
    ]
    const raw = execFileSync(bin, [workDir, ...caseNames], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })

    const failures = []
    for (const line of raw.trim().split('\n')) {
      if (!line.startsWith('RESULT|')) continue
      const parts = line.split('|')
      const payload = JSON.parse(parts[1])
      const diffPx = Number(parts[2])
      const mutErr = parts[4] || ''

      if (payload.error || mutErr) {
        failures.push(`${payload.name ?? 'unknown'}: js error ${payload.error ?? mutErr}`)
        continue
      }
      // 1. DOM damage MUST always be urgent (atomic) and block background yields when domDamaged is marked.
      if (payload.domDamageUrgency !== 'urgent') {
        failures.push(`${payload.name}: expected dom-damage urgency 'urgent', got '${payload.domDamageUrgency}'`)
      }
      if (payload.strictActual && payload.yieldBlockReason !== 'dom-damage') {
        failures.push(
          `${payload.name}: expected backgroundYieldBlockReason === 'dom-damage' when damaged, got '${payload.yieldBlockReason}'`,
        )
      }
      // 1b. Real app-CSS leak shapes MUST actually change visible pixels in real WebKit (cannot pass vacuously).
      if (
        (payload.name === 'real-satin-fit-content-mx-auto-atomic' ||
          payload.name === 'real-satin-has-rule-atomic' ||
          payload.name === 'real-satin-header-badge-atomic') &&
        diffPx <= 0
      ) {
        failures.push(`${payload.name}: expected visible viewport pixel diff > 0 in WebKit, got ${diffPx}`)
      }
      // 2. Post-mutation strict capture-window damage check must match the strict predicate before chunking.
      if (payload.strictActual !== payload.strictExpected) {
        failures.push(
          `${payload.name}: strictActual=${payload.strictActual} !== strictExpected=${payload.strictExpected}`,
        )
      }
      // 3. Explicit skip=false assertion so an always-true ("recapture") function FAILS!
      if (payload.name === 'static-below-window-skip-false' && payload.strictActual !== false) {
        failures.push(`${payload.name}: expected isStrictCaptureWindowDamage === false (skip), got true`)
      }
      // 4. Real Satin <List> must return true (recapture, preserving WebKit 0px/0px strictness).
      if (payload.name.startsWith('real-satin-') && payload.strictActual !== true) {
        failures.push(`${payload.name}: expected isStrictCaptureWindowDamage === true on real Satin List, got false`)
      }
      // 5. Randomized 500-DOM differential check must have 0 mismatches AND exercise skips (>0).
      if (payload.diff500) {
        if (payload.diff500.mismatches !== 0) {
          failures.push(`${payload.name}: ${payload.diff500.mismatches}/500 differential mismatches`)
        }
        if (payload.diff500.skips === 0) {
          failures.push(`${payload.name}: differential exercised 0 skip (false) cases`)
        }
      }

      const extra = payload.diff500
        ? ` diff500=${payload.diff500.mismatches} mismatches (${payload.diff500.skips} skip / ${payload.diff500.recaptures} recapture)`
        : ''
      console.log(
        `${payload.name.padEnd(40)} top=${String(payload.targetTop).padStart(6)} urgency=${payload.domDamageUrgency} strict=${payload.strictActual}/${payload.strictExpected} vpDiffPx=${String(diffPx).padStart(6)}${extra}`,
      )
    }

    if (failures.length) {
      console.error('\nFAILURES:')
      for (const f of failures) console.error('  -', f)
      process.exit(1)
    }
    console.log(`\nALL ${caseNames.length}/${caseNames.length} Apple WKWebView checks passed (real Satin markup, post-mutation classification, 500-DOM differential).`)
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
