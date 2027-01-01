import fs from 'fs';
import { stat } from 'fs/promises';
import path from 'path';
import { execSync } from 'child_process';
import { createRequire } from 'module';
import { pathToFileURL } from 'url';
import sql from './db/client.mjs';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import {
  polishTailoredResume,
  auditResumeQuality,
  normalizeBulletText,
  preferSourceIfThin,
  parseTenureMonths,
  sanitizeExperienceEntries,
  formatPeriodDisplay,
  isEmbeddedJobHeader,
  isIncompleteBullet,
  isGarbledBullet,
  normalizeExperienceBulletList,
  bulletsBudgetForRole as roleBulletBudget,
  elevateBulletToSenior,
  elevateBulletForEmployer,
  isSeniorToneEmployer,
  removeSplicedFragments,
  scrubResumeArtifacts,
  scrubSummaryKeywordParenSpam,
  stripUnsolicitedAiFromResume,
  filterProofPointsAlreadyInExperience,
  selectJdAlignedProofPoints,
  isBulletAnachronisticForPeriod,
  scrubAnachronisticTechFromBullet,
  bulletMentionsOtherCompany,
} from './resume-quality.mjs';
import {
  extractJdKeywords,
  extractJdTechKeywords,
  measureJdAlignment,
  alignResumeToJd,
  formatJdKeywordBlock,
  ensureAllRolesTailored,
  isJunkKeyword,
  isEditorIdeTool,
  isWeavableKeyword,
  isEmployerBrandKeyword,
  forceJdKeywordCoverage,
  JD_ALIGNMENT_TARGET,
} from './jd-keyword-align.mjs';
import { callFirstAvailableFallback } from './llm-fallback.mjs';
import { renderCategorizedSkills, sanitizeCompetencyList } from './resume-skills-html.mjs';
import { renderContactBarHtml } from './resume-contact-html.mjs';
import { gateResumeOnPostingAge, argvHasYes } from './job-posting-gate.mjs';
import { fetchAshbyJobDescription, parseAshbyJobRef, htmlToPlainJd } from './ashby-jd.mjs';
import { buildApplicationDocumentPaths } from './document-filename.mjs';
import { classifyCompany, classifyGccOpportunity } from './gcc-classify.mjs';
import { hydrateResumeProfile } from './profile-hydrate.mjs';
import { formatEducationLine } from './education-format.mjs';
import {
  analyzeJdProfileFit,
  formatHonestKeywordBlock,
  reframeExperienceFromProfile,
  buildHonestCompetencies,
  buildJdMatchedCompetencies,
  buildHonestSummary,
} from './jd-profile-match.mjs';
import {
  buildSourceResumeFromProfile,
  validateResumeAlignment,
  printAlignmentConfirmation,
  writeAlignmentReport,
} from './resume-alignment-validator.mjs';
import {
  isIndeedUrl,
  fetchIndeedJob,
  looksLikeUsableJd,
  indeedManualJdHint,
  IndeedFetchError,
} from './indeed-job.mjs';
import {
  stripJobBoardChrome,
} from './jd-keyword-align.mjs';
import {
  isNaukriUrl,
  fetchNaukriJob,
  stripNaukriChrome,
  looksLikeNaukriPollution,
  naukriManualJdHint,
  NaukriFetchError,
} from './naukri-job.mjs';
import {
  buildTailoringPlan,
  executeTailoringPlan,
  repairTailoredResume,
  measureMutableRoleCoverage,
  assertPreservedEquality,
  restorePreservedEmployers,
  scrubGapToolsFromMutableRoles,
  scrubInventedStackFromMutableRoles,
  finalizeCoverLetter,
} from './resume-tailoring-plan.mjs';
import {
  detectPersonaTrack,
  applyPersonaTrackToProfile,
} from './resume-persona-track.mjs';

let hf = null;
let hfUnavailable = false;
let hfTokenInUse = '';
const HF_MODEL = process.env.HF_MODEL || 'MiniMaxAI/MiniMax-M2.7';
const TARGET_MAP = 'data/current_eval.json';
const TEMPLATE_FILES = {
  'ats-mit': 'templates/ats-template-mit.html',
  'ats-berkeley': 'templates/ats-template-berkeley.html',
  'ats-wharton': 'templates/ats-template-wharton.html',
  'ats-iit': 'templates/ats-template-iit.html',
  'ats-stanford': 'templates/ats-template-stanford.html',
  'ats-faang': 'templates/ats-template-faang.html',
  'ats-executive': 'templates/ats-template-executive.html',
  'ats-professional': 'templates/ats-template-professional.html',
  'ats-modern-compact': 'templates/ats-template-mit.html',
  'ats-technical': 'templates/ats-template-iit.html',
  'ats-minimal': 'templates/ats-template-wharton.html',
  'ats-prime': 'templates/ats-template-prime.html',
  'ats-precision': 'templates/ats-template-precision.html',
  'ats-header': 'templates/ats-template-header.html',
  'ats-traditional': 'templates/ats-template-traditional.html',
  'ats-ivy': 'templates/ats-template-ivy.html',
  'ats-single': 'templates/ats-template-single.html',
  'ats-timeline': 'templates/ats-template-stanford.html',
  'ats-clean': 'templates/ats-template-berkeley.html',
  'ats-crest': 'templates/ats-template-crest.html',
};
const TEMPLATE = TEMPLATE_FILES['ats-professional'];
const require = createRequire(import.meta.url);

function debugLog(...args) {
  if (process.env.CAREER_OPS_DEBUG === '1') console.log(...args);
}

function resolveTemplatePath(profile) {
  const id = profile?.studio?.template_id || 'ats-professional';
  const file = TEMPLATE_FILES[id] || TEMPLATE_FILES['ats-professional'];
  if (fs.existsSync(file)) return file;
  return TEMPLATE;
}

function robustJsonParse(str) {
  try {
    return JSON.parse(str);
  } catch (e) {
    try {
      let inString = false;
      const charArray = Array.from(str);
      for (let i = 0; i < charArray.length; i++) {
        if (charArray[i] === '"' && (i === 0 || charArray[i - 1] !== '\\')) {
          inString = !inString;
        }
        if (inString && charArray[i] === '\n') {
          charArray[i] = '\\n';
        }
        if (inString && charArray[i] === '\r') {
          charArray[i] = '\\r';
        }
      }
      return JSON.parse(charArray.join(''));
    } catch (e2) {
      throw new Error(`Failed to parse AI response: ${str}. Parse error: ${e2.message}`);
    }
  }
}

const idOrUrl = process.argv[2];
const rawUserId = process.env.SCAN_USER_ID || 1;
const userId = Number.parseInt(String(rawUserId), 10);
if (!Number.isFinite(userId)) {
  throw new Error(`Invalid SCAN_USER_ID: ${rawUserId}`);
}

if (!idOrUrl) {
  console.error("Usage: tailor <job_id_or_url>");
  process.exit(1);
}

async function getHfClient(token) {
  hfTokenInUse = token || process.env.HUGGINGFACE_TOKEN || '';
  if (hfUnavailable) return null;
  if (hf) return hf;
  try {
    const candidatePaths = [
      process.env.APP_ROOT && path.join(process.env.APP_ROOT, 'node_modules'),
      process.env.APP_ROOT,
      process.cwd(),
    ].filter(Boolean);
    const resolved = require.resolve('@huggingface/inference', { paths: candidatePaths });
    const mod = await import(pathToFileURL(resolved).href);
    hf = new mod.HfInference(token || process.env.HUGGINGFACE_TOKEN);
    return hf;
  } catch (e) {
    hfUnavailable = true;
    console.warn('⚠ Tailoring SDK unavailable in this runtime. Using Hugging Face HTTP/API fallback for text generation.');
    return null;
  }
}

async function callHfChatViaHttp(messages, model) {
  if (!hfTokenInUse) return null;
  const targetModel = model || HF_MODEL;
  const response = await fetch('https://router.huggingface.co/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${hfTokenInUse}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: targetModel,
      messages,
      max_tokens: 3000,
      temperature: 0.2,
    }),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`HuggingFace API error ${response.status}: ${body.slice(0, 200)}`);
  }
  return response.json();
}

async function getChromium() {
  try {
    const mod = await import('playwright');
    return mod.chromium;
  } catch (err) {
    console.warn(`⚠ Playwright import failed: ${err.message}`);
    // Try playwright-core as fallback (installed separately in some setups)
    try {
      const coreMod = await import('playwright-core');
      return coreMod.chromium;
    } catch {
      // Neither available
    }
    return null;
  }
}

function r2ForcePathStyle() {
  const forceFlag = String(process.env.R2_FORCE_PATH_STYLE || '').trim();
  return forceFlag === '' || forceFlag === '1' || forceFlag.toLowerCase() === 'true';
}

function getR2Client() {
  const accountId = process.env.R2_ACCOUNT_ID || '';
  const accessKeyId = process.env.R2_ACCESS_KEY_ID || '';
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY || '';
  if (!accountId || !accessKeyId || !secretAccessKey) return null;

  const endpoint =
    process.env.R2_ENDPOINT?.trim() ||
    `https://${accountId}.r2.cloudflarestorage.com`;
  // Path-style is ON unless R2_FORCE_PATH_STYLE=0 (matches dashboard-v2/src/lib/r2-client.ts).

  return new S3Client({
    region: 'auto',
    endpoint,
    forcePathStyle: r2ForcePathStyle(),
    credentials: { accessKeyId, secretAccessKey },
  });
}

async function uploadToR2({ key, body, contentType }) {
  const bucket = process.env.R2_BUCKET || '';
  const client = getR2Client();
  if (!bucket || !client) {
    console.warn('[R2] Skip upload: missing bucket or client credentials');
    console.warn(`[R2] Debug: bucket="${bucket}", hasClient=${!!client}, accountId="${process.env.R2_ACCOUNT_ID?.slice(0, 6)}...", hasAccessKey=${!!process.env.R2_ACCESS_KEY_ID}, hasSecret=${!!process.env.R2_SECRET_ACCESS_KEY}`);
    return false;
  }
  try {
    console.log(`[R2] Config: endpoint="${process.env.R2_ENDPOINT?.trim() || `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`}", forcePathStyle=${r2ForcePathStyle()}`);
    console.log(`[R2] Uploading ${key} (${body.length} bytes) to bucket ${bucket}...`);
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      })
    );
    console.log(`[R2] Upload successful: ${key}`);
    return true;
  } catch (e) {
    console.error(`[R2] Upload failed for ${key}: ${e?.name || e?.message}`);
    if (e?.message?.includes('AccessDenied')) {
      console.error('[R2] Hint: Check your R2 token permissions (needs Object Read & Write)');
    }
    if (e?.message?.includes('NoSuchBucket')) {
      console.error(`[R2] Hint: Bucket "${bucket}" does not exist`);
    }
    return false;
  }
}


// ── UTILITIES ──

function stripBulletMarkdown(text) {
  return String(text || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^[•\-*▸]\s*/, '')
    .trim();
}

function formatBulletHtml(text) {
  // Defense-in-depth: never render a lowercase-starting experience bullet
  return escapeHtml(normalizeBulletText(stripBulletMarkdown(text)) || stripBulletMarkdown(text));
}

function renderExperience(exp, tailoredBullets, jdText = '', maxPages = 2) {
  if (!Array.isArray(exp) || exp.length === 0) return '';
  exp = sanitizeExperienceEntries(exp);

  // tailoredBullets can be:
  //   (a) a flat array of strings → legacy single-role mode (applied to most-relevant role)
  //   (b) an object { "0": [...], "1": [...] } → multi-role mode keyed by role index
  const isMultiRole = tailoredBullets && typeof tailoredBullets === 'object' && !Array.isArray(tailoredBullets);
  const flatBullets = Array.isArray(tailoredBullets) ? tailoredBullets : null;

  // For legacy flat-array mode: find the most relevant job
  let tailoredJobIndex = 0;
  if (flatBullets && flatBullets.length > 0 && jdText) {
    const jdLower = jdText.toLowerCase();
    let bestScore = -1;
    exp.forEach((job, idx) => {
      const jobText = `${job.role} ${job.company} ${(job.bullets || []).join(' ')}`.toLowerCase();
      const jdKeywords = jdLower.match(/\b\w{4,}\b/g) || [];
      const score = jdKeywords.filter(kw => jobText.includes(kw)).length;
      if (score > bestScore) {
        bestScore = score;
        tailoredJobIndex = idx;
      }
    });
    debugLog(`[DEBUG] Selected job #${tailoredJobIndex + 1} (${exp[tailoredJobIndex]?.role} at ${exp[tailoredJobIndex]?.company}) for tailored bullets`);
  } else if (!isMultiRole) {
    debugLog(`[DEBUG] No tailored bullets or JD provided. Using original bullets for all jobs.`);
  } else {
    debugLog(`[DEBUG] Multi-role tailoring: ${Object.keys(tailoredBullets).length} roles received tailored bullets`);
  }

  // Date patterns to aggressively strip from company/role
  const datePatterns = [
    /\b\d{4}\s*(?:[-–—]|to)\s*(?:\d{4}|present|current|now)\b/gi,
    /\b(?:January|February|March|April|May|June|July|August|September|October|November|December|Sept|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?\s*\d{4}\b/gi,
    /\b20\d{2}\b/g,
    /\b(?:present|current|now)\b/gi,
  ];
  
  const stripDates = (text) => {
    let cleaned = text;
    for (const pattern of datePatterns) {
      cleaned = cleaned.replace(pattern, '').trim();
    }
    return cleaned.replace(/\s*[|—–-]\s*$/, '').replace(/^\s*[|—–-]\s*/, '').trim();
  };

  return exp.map((job, idx) => {
    // Multi-role mode: check if AI provided bullets for this role index
    let roleBullets = null;
    if (isMultiRole && tailoredBullets[String(idx)]) {
      roleBullets = tailoredBullets[String(idx)];
      debugLog(`[DEBUG] Applying ${roleBullets.length} tailored bullets to job #${idx + 1} (${job.role})`);
    } else if (flatBullets && flatBullets.length > 0 && idx === tailoredJobIndex) {
      roleBullets = flatBullets;
      debugLog(`[DEBUG] Applying ${roleBullets.length} tailored bullets to job #${idx + 1} (${job.role})`);
    }
    const tenureMonths = parseTenureMonths(job.period);
    const budget = roleBulletBudget(idx, { tenureMonths, maxPages });
    // Never fall back to profile AI/LLM invent when JD is not a core AI role.
    const sourceSafe = stripUnsolicitedAiFromResume(
      { experience: { '0': job.bullets || [] } },
      jdText,
    ).experience?.['0'] || [];
    const candidates = (roleBullets
      ? roleBullets.slice(0, budget + 2)
      : sourceSafe.slice(0, budget + 2)
    );
    // Merge orphan fragments; if tailored output is thin/broken, prefer profile source facts.
    // Company-aware tone: senior LinkedIn bar only for Quest / Glidewell / INTVERSE / Srijan;
    // mid-level professional polish for Athena & Tully Pte / Rubico / Artisanssoft (and other older roles).
    const employerToneKey = `${job.company || ''} ${job.role || ''}`;
    const normalizedBullets = preferSourceIfThin(candidates, sourceSafe, {
      minCount: Math.min(3, budget),
      maxBullets: budget,
      company: employerToneKey,
    })
      .filter((b) => !isEmbeddedJobHeader(b))
      .map((b) => scrubAnachronisticTechFromBullet(b, job.period))
      .filter((b) => !isBulletAnachronisticForPeriod(b, job.period))
      .filter((b) => !bulletMentionsOtherCompany(b, job.company, exp))
      .map((b) => normalizeBulletText(elevateBulletForEmployer(String(b || ''), employerToneKey), employerToneKey))
      .filter((b) => b.length >= 20 && !isIncompleteBullet(b));
    // Final AI scrub after preferSourceIfThin (defense in depth)
    const aiSafeBullets = stripUnsolicitedAiFromResume(
      { experience: { '0': normalizedBullets } },
      jdText,
    ).experience?.['0'] || normalizedBullets;

    let role = (job.role || '').trim();
    let company = (job.company || '').trim();
    let dates = formatPeriodDisplay(job.period || '');

    // Show role title only — never append (Contract) / (Freelance) labels
    role = role.replace(/\s*\((?:contract|freelance|temporary|project)\)\s*/gi, '').trim();
    
    // Aggressively strip dates from role and company
    role = stripDates(role);
    company = stripDates(company);
    
    // Clean up: if company is in role text, extract it
    if (role && !company) {
      // Try to detect company in role string using common suffixes
      const companySuffixPattern = /(.*?(?:Solutions|Services|Technologies|Tech|Labs|Inc\.?|LLC|Ltd\.?|Corp\.?|Company|Group|Partners|Consulting|Systems|Software|Digital|Global|Engineering|Engineers|Products|Media|Enterprises|Holdings|Platforms|Ventures|Studios))\s*(?:—|\||-|–)?\s*(.+)/i;
      const match = role.match(companySuffixPattern);
      if (match) {
        company = match[1].trim();
        role = match[2].trim();
      }
    }
    
    // Final cleanup - remove any remaining date-like text
    role = stripDates(role);
    company = stripDates(company);
    
    // If role and company are identical, keep only role
    if (role.toLowerCase() === company.toLowerCase()) {
      company = '';
    }
    
    // Clean layout: Company — Role (left)    Dates (right)
    const hasCompanyInRole = role.toLowerCase().includes(company.toLowerCase()) && company.length > 3;
    const hasRoleInCompany = company.toLowerCase().includes(role.toLowerCase()) && role.length > 3;
    
    let titleLeft = '';
    if (company && role && !hasCompanyInRole && !hasRoleInCompany) {
      titleLeft = `<span class="job-company">${company}</span> - <span class="job-title">${role}</span>`;
    } else if (role && hasCompanyInRole) {
      // Role already contains company - just show role
      titleLeft = `<span class="job-title">${role}</span>`;
    } else if (company && hasRoleInCompany) {
      // Company contains role - just show company
      titleLeft = `<span class="job-company">${company}</span>`;
    } else if (company) {
      titleLeft = `<span class="job-company">${company}</span>`;
    } else if (role) {
      titleLeft = `<span class="job-title">${role}</span>`;
    }

    // Filter tech_stack to JD-relevant items; show all if no JD
    const jdLower = String(jdText || '').toLowerCase();
    const rawStack = Array.isArray(job.tech_stack) ? job.tech_stack : [];
    const techMatchesJd = (tech) => {
      const t = String(tech || '').trim().toLowerCase();
      if (!t) return false;
      if (t === 'c#' || t === 'csharp') return /\bc#(?=[^\w]|$)/i.test(jdLower) || /\bcsharp\b/i.test(jdLower);
      if (t === '.net' || t === '.net core' || t === 'dotnet' || t === 'asp.net') {
        return /(?:^|[^\w])(?:\.net|dotnet)\b/i.test(jdLower) || /\basp\.net\b/i.test(jdLower);
      }
      if (t === 'c++' || t === 'cpp') return /c\+\+/i.test(jdLower);
      if (t === 'rabbitmq') return jdLower.includes('rabbitmq') || jdLower.includes('rabbit mq') || jdLower.includes('rabbit-mq');
      if (t === 'fastapi') return jdLower.includes('fastapi') || jdLower.includes('fast api');
      if (t === 'iot' && (/\biot\b/.test(jdLower) || jdLower.includes('internet of things'))) return true;
      if (t === 'mqtt' && /\bmqtt\b/.test(jdLower)) return true;
      if (t === 'openai' || t === 'openai api') return /\bopenai\b/.test(jdLower) || /\bchatgpt\b/.test(jdLower);
      if (t === 'k8s' && (/\bk8s\b/.test(jdLower) || jdLower.includes('kubernetes'))) return true;
      if (t === 'kubernetes' && (jdLower.includes('kubernetes') || /\bk8s\b/.test(jdLower))) return true;
      if (t === 'aws' && (/\baws\b/.test(jdLower) || jdLower.includes('amazon web services'))) return true;
      if (t === 'azure' && /\bazure\b/.test(jdLower)) return true;
      if (t === 'gcp' && (/\bgcp\b/.test(jdLower) || jdLower.includes('google cloud'))) return true;
      if (t === 'microservices' && /\bmicroservice/.test(jdLower)) return true;
      if (t === 'rest api' || t === 'restful apis' || t === 'rest') return /\brest/.test(jdLower);
      if (t === 'node.js' || t === 'nodejs' || t === 'node') return /\bnode(?:\.?js)?\b/.test(jdLower);
      if (t === 'react' || t === 'react.js' || t === 'reactjs') return /\breact(?:\.?js)?\b/.test(jdLower);
      if (t === 'java') return /\bjava\b/.test(jdLower);
      if (t === 'python') return /\bpython\b/.test(jdLower);
      if (t === 'spring' || t === 'spring boot') return /\bspring(?:\s*boot)?\b/.test(jdLower);
      if (t === 'kafka') return /\bkafka\b/.test(jdLower);
      if (t === 'sql server' || t === 'mssql') return /sql\s*server|mssql/i.test(jdLower);
      if (t.length <= 3) {
        return new RegExp(`(?<![A-Za-z0-9])${t.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'i').test(jdLower);
      }
      return jdLower.includes(t);
    };
    const filtered = jdLower.length > 40
      ? rawStack.filter(techMatchesJd)
      : rawStack;
    const displayStack = (filtered.length > 0 && filtered.length < 3 && rawStack.length >= 3)
      ? [...filtered, ...rawStack.filter((t) => !filtered.includes(t))].slice(0, 6)
      : filtered;
    const techLine = displayStack.length
      ? `\n      <div class="job-tech">${escapeHtml(displayStack.join(', '))}</div>`
      : '';

    return `
    <div class="job">
      <div class="job-header">
        <div>${titleLeft}</div>
        <div class="job-dates">${dates}</div>
      </div>${techLine}
      <ul>
        ${aiSafeBullets.map(b => `<li>${formatBulletHtml(b)}</li>`).join('')}
      </ul>
    </div>
  `}).join('');
}

function renderEducation(edu) {
  if (!Array.isArray(edu) || edu.length === 0) return '';
  return edu.map((e) => `<div>${escapeHtml(formatEducationLine(e))}</div>`).join('');
}

function renderAchievements(proofPoints) {
  if (!Array.isArray(proofPoints) || proofPoints.length === 0) return '';
  return `<ul>${proofPoints.map((p) => {
    const name = escapeHtml(p?.name || 'Achievement');
    const metric = escapeHtml(p?.hero_metric || '');
    return `<li><strong>${name}:</strong> ${metric}</li>`;
  }).join('')}</ul>`;
}

function renderProjects(projects) {
  if (!projects) return '';
  return projects.map(p => `
    <div class="project">
      <span style="font-weight: bold;">${p.name}:</span> ${p.hero_metric}
    </div>
  `).join('');
}


// Career span from earliest role start → latest end (or present)
function parseJobMonthIndex(periodStr, which = 'start') {
  const monthNames = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  };
  const parts = String(periodStr || '').split(/\s*(?:[-–—]|to)\s*/i);
  const target = which === 'start' ? parts[0] : (parts[1] || parts[0]);
  const clean = (target || '').trim().toLowerCase();
  if (/^(?:present|current|now)$/.test(clean)) {
    const now = new Date();
    return now.getFullYear() * 12 + now.getMonth();
  }
  const m = clean.match(
    /\b(january|february|march|april|may|june|july|august|september|october|november|december|sept|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)\.?\s+(\d{4})\b/
  );
  if (m) return parseInt(m[2], 10) * 12 + monthNames[m[1].slice(0, 3)];
  const y = clean.match(/\b(19|20)\d{2}\b/);
  if (y) return parseInt(y[0], 10) * 12;
  return null;
}

function calculateYearsOfExperience(experience) {
  if (!Array.isArray(experience) || experience.length === 0) return 0;

  let earliest = Infinity;
  let latest = 0;
  const nowMonths = new Date().getFullYear() * 12 + new Date().getMonth();

  for (const job of experience) {
    const start = parseJobMonthIndex(job.period, 'start');
    const end = parseJobMonthIndex(job.period, 'end');
    if (start != null) earliest = Math.min(earliest, start);
    if (end != null) latest = Math.max(latest, end);
    else if (start != null) latest = Math.max(latest, nowMonths);
  }

  if (!Number.isFinite(earliest) || earliest === Infinity) return 0;
  const months = Math.max(0, latest - earliest);
  return Math.max(1, Math.floor(months / 12));
}

function narrativeYearsHint(profile) {
  const story = `${profile?.narrative?.exit_story || ''} ${profile?.narrative?.headline || ''}`;
  const m = story.match(/(\d+)\+?\s*years/i);
  return m ? parseInt(m[1], 10) : 0;
}

function effectiveYearsOfExperience(profile) {
  const span = calculateYearsOfExperience(profile?.experience || []);
  return Math.max(span, narrativeYearsHint(profile));
}

function resolveResumePageBudget(yearsExp, roleCount) {
  if (yearsExp >= 10 || roleCount >= 8) return 3;
  if (yearsExp >= 6 || roleCount >= 5) return 2;
  if (yearsExp >= 4 || roleCount >= 4) return 2;
  return 1;
}

function buildExperienceDigestForPrompt(experience, maxRoles = 6) {
  if (!Array.isArray(experience) || experience.length === 0) {
    return '(No roles in profile — keep the summary generic and honest; do not invent employers.)';
  }
  return experience
    .slice(0, maxRoles)
    .map((e) => {
      const role = e?.role || e?.title || 'Role';
      const company = e?.company || 'Company';
      const period = e?.period || '';
      const blurb = (e?.bullets || []).filter(Boolean).join('\n  ');
      return `• ${role} — ${company} (${period}):\n  ${blurb}`;
    })
    .join('\n\n');
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Soft-wrap long lines on word boundaries — never mid-word ellipsis. */
function wrapSummaryLine(line, maxLen) {
  const text = String(line || '').trim();
  if (!text) return [];
  if (text.length <= maxLen) return [text];
  const words = text.split(/\s+/);
  const out = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
      continue;
    }
    if (`${cur} ${w}`.length <= maxLen) cur = `${cur} ${w}`;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Plain summary for white-space: pre-line — keep full sentences, wrap instead of "…". */
function normalizeResumeSummaryPlain(rawSummary, yearsExp) {
  let t = String(rawSummary || '').replace(/\s*—\s*/g, ': ').replace(/\s*–\s*/g, ' - ').trim();
  const y = Number(yearsExp) || 0;
  if (!t) {
    t =
      y > 0
        ? `Engineer with ${y}+ years shipping production software, APIs, and reliability-focused systems.\nHands-on with design, delivery, incident ownership, and performance tuning.\nComfortable owning features end-to-end across distributed backends and cloud infrastructure.`
        : `Engineer focused on production systems, APIs, and measurable delivery.\nOwns implementation through monitoring, incidents, and iterative improvements.\nWorks with modern backend stacks and cross-functional partners.`;
  }
  let lines = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 1) {
    const parts = t.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
    if (parts.length > 1) lines = parts;
  }
  const maxLines = y >= 7 ? 8 : 6;
  const maxLen = 320;
  const wrapped = lines.flatMap((line) => wrapSummaryLine(line, maxLen));
  return wrapped.slice(0, maxLines).join('\n');
}

function formatResumeSummaryHtml(rawSummary, yearsExp) {
  return escapeHtml(normalizeResumeSummaryPlain(rawSummary, yearsExp));
}

/**
 * ATS-style overlap score: how many distinct resume lines (superpowers, bullets,
 * tailored competencies) share at least one meaningful token with the JD.
 * This is NOT the same as third-party checkers (parse rate, grammar, quantified impact).
 */
function calculateATSScore(profile, jdText, tailoring) {
  if (!jdText || !tailoring) {
    return { score: 0, matched: 0, total: 0, totalMatched: 0, matchedSample: [], missing: [] };
  }

  const jdFit = profile ? analyzeJdProfileFit(jdText, profile) : null;
  const jdKeywords = jdFit?.honest?.length
    ? jdFit.honest
    : extractJdKeywords(jdText, 25);
  if (jdKeywords.length > 0) {
    const alignment = measureJdAlignment(tailoring, jdKeywords);
    return {
      score: alignment.score,
      matched: alignment.matched.length,
      total: jdKeywords.length,
      totalMatched: alignment.matched.length,
      matchedSample: alignment.matched.slice(0, 10),
      missing: alignment.missing,
      jdKeywords,
      honestOnly: Boolean(jdFit?.honest?.length),
      gapKeywords: jdFit?.gaps || [],
    };
  }

  const jdLower = String(jdText).toLowerCase();
  const matched = [];

  // Collect tailored experience bullets (multi-role object or flat array)
  const tailoredBullets = [];
  const expData = tailoring?.experience;
  if (expData && typeof expData === 'object' && !Array.isArray(expData)) {
    // Multi-role object: {"0": [...], "1": [...], ...}
    Object.values(expData).forEach(bullets => {
      if (Array.isArray(bullets)) tailoredBullets.push(...bullets);
    });
  } else if (Array.isArray(expData)) {
    tailoredBullets.push(...expData);
  }

  const rawLines = [
    ...(profile.narrative?.superpowers || []),
    ...(profile.experience?.flatMap((e) => e.bullets || []) || []),
    ...(tailoring?.core_competencies || []),
    ...tailoredBullets,
    ...(tailoring?.summary ? [tailoring.summary] : []),
  ]
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  const profileSkills = [...new Set(rawLines)];

  for (const skill of profileSkills) {
    const skillLower = skill.toLowerCase();
    const keywords = skillLower.split(/[,;\s|/()+]+/).filter((k) => k.length > 2);
    const tokenHit =
      keywords.length > 0
        ? keywords.some((kw) => jdLower.includes(kw))
        : skillLower.length > 2 && jdLower.includes(skillLower);
    if (tokenHit) matched.push(skill);
  }

  const uniqueMatches = [...new Set(matched)];
  const m = uniqueMatches.length;
  const n = profileSkills.length;

  const tokenScore = n === 0 ? 0 : Math.min(100, m * 5 + 50);
  const ratioScore = n === 0 ? 0 : Math.round((m / n) * 100);
  const finalScore = Math.min(100, Math.max(tokenScore, ratioScore));

  return {
    score: finalScore,
    matched: m,
    total: n,
    totalMatched: m,
    matchedSample: uniqueMatches.slice(0, 10),
  };
}

// Generate visual ATS score bar
function generateATSScoreBar(score) {
  const color = score >= 85 ? '#10b981' : score >= 70 ? '#f59e0b' : '#ef4444';
  return `
    <div style="margin: 10px 0;">
      <div style="font-size: 9pt; color: #666; margin-bottom: 3px;">ATS Compatibility Score</div>
      <div style="background: #e5e7eb; height: 8px; border-radius: 4px; overflow: hidden;">
        <div style="background: ${color}; width: ${score}%; height: 100%; border-radius: 4px;"></div>
      </div>
      <div style="font-size: 10pt; font-weight: bold; color: ${color}; margin-top: 2px;">${score}/100</div>
    </div>
  `;
}

// sync cv.md if profile.yml is newer
async function checkSync() {
  try {
    const syncScriptPath = path.join(process.cwd(), 'sync-profile.mjs');
    if (!fs.existsSync(syncScriptPath)) {
      return;
    }
    const profileStat = await stat(path.join(process.cwd(), 'config', 'profile.yml'));
    let cvStat;
    try { cvStat = await stat(path.join(process.cwd(), 'cv.md')); } catch {}

    if (!cvStat || profileStat.mtime > cvStat.mtime) {
      console.log('🔄 Profile change detected. Synchronizing cv.md...');
      execSync(`"${process.execPath}" "${syncScriptPath}"`);
    }
  } catch (e) {
    console.warn('⚠️ Could not check profile sync:', e.message);
  }
}

async function scrapeJD(url) {
  const normalizeUrl = (value) => {
    if (!value) return value;
    let next = String(value).trim();
    // Handle protocol-relative URLs like //duckduckgo.com/...
    if (next.startsWith('//')) next = `https:${next}`;
    // Handle URLs missing scheme like duckduckgo.com/...
    if (!/^https?:\/\//i.test(next) && /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(next)) {
      next = `https://${next}`;
    }
    try {
      const u = new URL(next);
      // Unwrap DuckDuckGo redirect links: https://duckduckgo.com/l/?uddg=<encoded>
      if (u.hostname.includes('duckduckgo.com') && u.pathname.startsWith('/l/')) {
        const ud = u.searchParams.get('uddg');
        if (ud) {
          try {
            return decodeURIComponent(ud);
          } catch {
            return ud;
          }
        }
      }
    } catch {
      // leave as-is; caller will handle failure
    }
    return next;
  };

  const targetUrl = normalizeUrl(url);
  console.log(`🌐 Scraping job description from: ${targetUrl}`);

  // Indeed desktop is Cloudflare-gated — use mobile embedded _initialData
  if (isIndeedUrl(targetUrl)) {
    console.log('🎯 Indeed URL detected. Fetching via mobile embedded endpoint…');
    try {
      const job = await fetchIndeedJob(targetUrl);
      if (job.text && job.text.length > 200) {
        console.log(
          `✅ Indeed JD extracted (${job.text.length} chars) — ${job.company} / ${job.title}`
        );
        return job.text;
      }
    } catch (err) {
      console.warn(`⚠️ Indeed mobile fetch failed: ${err.message}. Falling back to default scraper.`);
    }
  }

  if (isNaukriUrl(targetUrl)) {
    console.log('🎯 Naukri URL detected. Fetching JD via Jina (strips similar-jobs chrome)…');
    try {
      const text = await fetchNaukriJob(targetUrl);
      if (text && looksLikeUsableJd(text, { minLength: 220 })) {
        console.log(`✅ Naukri JD extracted (${text.length} chars)`);
        return text;
      }
    } catch (err) {
      if (err?.naukriBlocked) throw err;
      console.warn(`⚠️ Naukri Jina fetch failed: ${err.message}`);
    }
    // Never Playwright/HTML-dump a Naukri listing — "Similar jobs" leaks other stacks
    // (Python fullstack, Nest) and the tailor then invents FastAPI/Angular on Quest.
    throw new NaukriFetchError(naukriManualJdHint(targetUrl));
  }

  // Ashby (jobs.ashbyhq.com/{slug}/{id} or custom board ?ashby_jid=)
  // Playwright + HTML fetch get an empty SPA shell on jobs.bureau.id etc.
  if (parseAshbyJobRef(targetUrl)) {
    try {
      const ashby = await fetchAshbyJobDescription(targetUrl);
      if (ashby?.text) {
        console.log(`✅ Successfully extracted job description via Ashby board API (${ashby.text.length} chars).`);
        return ashby.text;
      }
    } catch (err) {
      console.warn(`⚠️ Ashby board API failed: ${err.message}. Falling back to default scraper.`);
    }
  }

  // Intercept BambooHR URLs to fetch clean JSON details directly
  let bhrSubdomain = null;
  let bhrJobId = null;
  try {
    const parsedUrl = new URL(targetUrl);
    if (parsedUrl.hostname.endsWith('bamboohr.com')) {
      bhrSubdomain = parsedUrl.hostname.split('.')[0];
      if (parsedUrl.pathname.startsWith('/careers/')) {
        const parts = parsedUrl.pathname.split('/');
        bhrJobId = parts[2];
      } else if (parsedUrl.pathname === '/jobs/view.php') {
        bhrJobId = parsedUrl.searchParams.get('id');
      }
    }
  } catch (err) {
    // Ignore URL parsing errors
  }

  if (bhrSubdomain && bhrJobId) {
    const detailUrl = `https://${bhrSubdomain}.bamboohr.com/careers/${bhrJobId}/detail`;
    console.log(`🎯 BambooHR URL detected. Fetching JSON detail from: ${detailUrl}`);
    try {
      const res = await fetch(detailUrl, { 
        headers: { 
          'User-Agent': 'career-ops-tailor/1.0',
          'Accept': 'application/json'
        } 
      });
      if (res.ok) {
        const json = await res.json();
        const title = json.result?.jobOpening?.jobOpeningName || '';
        const department = json.result?.jobOpening?.departmentLabel || '';
        const descriptionHtml = json.result?.jobOpening?.description || '';
        
        // Convert descriptionHtml to clean structured text
        const descriptionText = htmlToPlainJd(descriptionHtml);
          
        const text = `Job Title: ${title}\nDepartment: ${department}\n\nDescription:\n${descriptionText}`;
        console.log(`✅ Successfully extracted job description via BambooHR detail API (${text.length} chars).`);
        return text;
      } else {
        console.warn(`⚠️ BambooHR detail API returned status ${res.status}. Falling back to default scraper.`);
      }
    } catch (err) {
      console.warn(`⚠️ BambooHR detail API request failed: ${err.message}. Falling back to default scraper.`);
    }
  }

  // Intercept Greenhouse Board URLs to fetch clean JSON details
  let ghBoardToken = null;
  let ghJobId = null;
  try {
    const parsedUrl = new URL(targetUrl);
    // Matches boards.greenhouse.io/<board_token>/jobs/<job_id>
    // and job-boards.greenhouse.io/.../<job_id>
    if (parsedUrl.hostname.endsWith('greenhouse.io')) {
      const pathParts = parsedUrl.pathname.split('/').filter(Boolean);
      // Pattern: /<board_token>/jobs/<job_id>
      if (pathParts.length >= 3 && pathParts[1] === 'jobs') {
        ghBoardToken = pathParts[0];
        ghJobId = pathParts[2];
      }
    }
  } catch (err) {
    // Ignore URL parsing errors
  }

  if (ghBoardToken && ghJobId) {
    const ghApiUrl = `https://boards-api.greenhouse.io/v1/boards/${ghBoardToken}/jobs/${ghJobId}`;
    console.log(`🎯 Greenhouse URL detected. Fetching JSON from: ${ghApiUrl}`);
    try {
      const res = await fetch(ghApiUrl, {
        headers: {
          'User-Agent': 'career-ops-tailor/1.0',
          'Accept': 'application/json'
        }
      });
      if (res.ok) {
        const json = await res.json();
        const title = json.title || '';
        const location = json.location?.name || '';
        const contentHtml = json.content || '';

        const contentText = htmlToPlainJd(contentHtml);

        const text = `Job Title: ${title}\nLocation: ${location}\n\nDescription:\n${contentText}`;
        console.log(`✅ Successfully extracted job description via Greenhouse Board API (${text.length} chars).`);
        return text;
      } else {
        console.warn(`⚠️ Greenhouse Board API returned status ${res.status}. Falling back to default scraper.`);
      }
    } catch (err) {
      console.warn(`⚠️ Greenhouse Board API request failed: ${err.message}. Falling back to default scraper.`);
    }
  }

  // Intercept Lever URLs to fetch clean JSON details
  let leverPostingId = null;
  try {
    const parsedUrl = new URL(targetUrl);
    // Matches jobs.lever.co/<company>/<posting_id>
    if (parsedUrl.hostname === 'jobs.lever.co') {
      const pathParts = parsedUrl.pathname.split('/').filter(Boolean);
      if (pathParts.length >= 2) {
        leverPostingId = targetUrl; // Use full URL as the posting endpoint
      }
    }
  } catch (err) {
    // Ignore URL parsing errors
  }

  if (leverPostingId) {
    console.log(`🎯 Lever URL detected. Fetching from Lever postings API...`);
    try {
      // Lever's public postings API: just append /json to the posting URL
      const leverUrl = leverPostingId.replace(/\/$/, '');
      const res = await fetch(leverUrl, {
        headers: {
          'User-Agent': 'career-ops-tailor/1.0',
          'Accept': 'text/html'
        }
      });
      if (res.ok) {
        const html = await res.text();
        // Lever pages have structured content in the HTML even without JS
        const stripped = htmlToPlainJd(html);
        if (stripped.length > 200) {
          console.log(`✅ Successfully extracted job description from Lever page (${stripped.length} chars).`);
          return stripped.slice(0, 15000);
        }
      }
      console.warn(`⚠️ Lever page fetch returned insufficient content. Falling back to default scraper.`);
    } catch (err) {
      console.warn(`⚠️ Lever page request failed: ${err.message}. Falling back to default scraper.`);
    }
  }

  async function fetchHtmlJdFallback() {
    const res = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const jsonLdMatches = html.match(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
    for (const block of jsonLdMatches) {
      try {
        const jsonStr = block.replace(/<script[^>]*>/i, '').replace(/<\/script>/i, '').trim();
        const data = JSON.parse(jsonStr);
        const items = Array.isArray(data) ? data : [data];
        for (const item of items) {
          if (item['@type'] === 'JobPosting' || item['@type']?.includes?.('JobPosting')) {
            const parts = [];
            if (item.title) parts.push(`Job Title: ${item.title}`);
            if (item.hiringOrganization?.name) parts.push(`Company: ${item.hiringOrganization.name}`);
            if (item.description) {
              const descText = htmlToPlainJd(item.description);
              parts.push(`Description:\n${descText}`);
            }
            const text = parts.join('\n');
            if (text.length > 200) return text.slice(0, 15000);
          }
        }
      } catch {
        /* try next block */
      }
    }
    const stripped = htmlToPlainJd(html);
    if (stripped.length > 200) return stripped.slice(0, 15000);
    throw new Error('HTML fetch returned insufficient content');
  }

  const chromium = await getChromium();
  if (chromium) {
    const launchAttempts = [
      { args: ['--disable-http2'], label: 'http1' },
      { args: [], label: 'default' },
    ];
    let lastErr = null;
    for (const attempt of launchAttempts) {
      let browser;
      try {
        browser = await chromium.launch({ headless: true, args: attempt.args });
        const context = await browser.newContext({
          userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          viewport: { width: 1280, height: 800 },
          ignoreHTTPSErrors: true,
          extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
        });
        const page = await context.newPage();
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(2000);

        let text = '';
        if (targetUrl.includes('indeed.com')) {
          text = await page.evaluate(() => {
            const jdContainer = document.getElementById('jobDescriptionText')
              || document.querySelector('.jobsearch-JobComponent-description')
              || document.querySelector('.jobsearch-BodyContainer');
            return jdContainer ? jdContainer.innerText : document.body.innerText;
          });
        } else if (isNaukriUrl(targetUrl)) {
          await browser.close();
          throw new NaukriFetchError(naukriManualJdHint(targetUrl));
        } else {
          text = await page.evaluate(() => document.body.innerText);
        }
        await browser.close();
        if (text && text.trim().length > 100) return text.trim();
        lastErr = new Error('Playwright returned empty page text');
      } catch (err) {
        if (err?.naukriBlocked || err?.indeedBlocked) throw err;
        lastErr = err;
        console.warn(`⚠ Playwright scrape (${attempt.label}) failed: ${err.message}`);
        if (browser) {
          try { await browser.close(); } catch { /* ignore */ }
        }
        if (!/ERR_HTTP2|PROTOCOL_ERROR|net::|Timeout/i.test(String(err.message || ''))) {
          break;
        }
      }
    }
    if (isNaukriUrl(targetUrl)) {
      throw lastErr?.naukriBlocked ? lastErr : new NaukriFetchError(naukriManualJdHint(targetUrl));
    }
    try {
      console.warn('⚠ Falling back to HTML fetch after Playwright errors…');
      return await fetchHtmlJdFallback();
    } catch (fetchErr) {
      throw new Error(`Scrape failed: ${lastErr?.message || 'unknown'} | fetch fallback: ${fetchErr.message}`);
    }
  }

  if (isNaukriUrl(targetUrl)) {
    throw new NaukriFetchError(naukriManualJdHint(targetUrl));
  }

  console.warn('⚠ Playwright unavailable in this runtime. Falling back to enhanced HTML fetch.');
  try {
    const res = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const html = await res.text();

    // Strategy 1: Extract JSON-LD structured data (most job boards embed this for SEO)
    const jsonLdMatches = html.match(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
    for (const block of jsonLdMatches) {
      try {
        const jsonStr = block.replace(/<script[^>]*>/i, '').replace(/<\/script>/i, '').trim();
        const data = JSON.parse(jsonStr);
        const items = Array.isArray(data) ? data : [data];
        for (const item of items) {
          if (item['@type'] === 'JobPosting' || item['@type']?.includes?.('JobPosting')) {
            const parts = [];
            if (item.title) parts.push(`Job Title: ${item.title}`);
            if (item.hiringOrganization?.name) parts.push(`Company: ${item.hiringOrganization.name}`);
            if (item.jobLocation?.address?.addressLocality) parts.push(`Location: ${item.jobLocation.address.addressLocality}`);
            if (item.description) {
              const descText = item.description
                .replace(/<br\s*\/?>/gi, '\n')
                .replace(/<\/p>/gi, '\n\n')
                .replace(/<\/li>/gi, '\n')
                .replace(/<[^>]+>/g, ' ')
                .replace(/&nbsp;/g, ' ')
                .replace(/&amp;/g, '&')
                .replace(/\n\s*\n/g, '\n\n')
                .trim();
              parts.push(`\nDescription:\n${descText}`);
            }
            if (item.qualifications) parts.push(`\nQualifications:\n${item.qualifications}`);
            if (item.skills) parts.push(`\nSkills:\n${item.skills}`);
            if (item.responsibilities) parts.push(`\nResponsibilities:\n${item.responsibilities}`);
            const text = parts.join('\n');
            if (text.length > 100) {
              console.log(`✅ Extracted job description from JSON-LD structured data (${text.length} chars).`);
              return text;
            }
          }
        }
      } catch {
        // Invalid JSON-LD, continue
      }
    }

    // Strategy 2: Extract from Next.js/React __NEXT_DATA__ or similar embedded JSON
    const nextDataMatch = html.match(/<script[^>]*id\s*=\s*["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
    if (nextDataMatch) {
      try {
        const nextData = JSON.parse(nextDataMatch[1]);
        const pageProps = nextData?.props?.pageProps;
        if (pageProps) {
          const jobData = pageProps.job || pageProps.jobPosting || pageProps.listing || pageProps.data;
          if (jobData && (jobData.description || jobData.content || jobData.body)) {
            const desc = jobData.description || jobData.content || jobData.body || '';
            const title = jobData.title || jobData.name || '';
            const descText = String(desc)
              .replace(/<[^>]+>/g, ' ')
              .replace(/&nbsp;/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();
            if (descText.length > 100) {
              const text = `Job Title: ${title}\n\nDescription:\n${descText}`;
              console.log(`✅ Extracted job description from __NEXT_DATA__ (${text.length} chars).`);
              return text;
            }
          }
        }
      } catch {
        // Invalid JSON, continue
      }
    }

    // Strategy 3: Smart HTML stripping with noise removal
    const stripped = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<header[\s\S]*?<\/header>/gi, ' ')
      .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
      .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n\n')
      .replace(/<\/li>/gi, '\n')
      .replace(/<\/div>/gi, '\n')
      .replace(/<\/h[1-6]>/gi, '\n\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\n\s*\n/g, '\n\n')
      .replace(/[ \t]+/g, ' ')
      .trim();

    if (stripped.length > 200) {
      console.log(`📄 Extracted job description from HTML content (${stripped.length} chars).`);
      return stripped.slice(0, 15000);
    }

    // Strategy 4: If all else fails, try meta description
    const metaDesc = html.match(/<meta[^>]*name\s*=\s*["']description["'][^>]*content\s*=\s*["']([^"']+)["']/i);
    const ogDesc = html.match(/<meta[^>]*property\s*=\s*["']og:description["'][^>]*content\s*=\s*["']([^"']+)["']/i);
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const fallbackParts = [];
    if (titleMatch) fallbackParts.push(`Job Title: ${titleMatch[1].trim()}`);
    if (metaDesc) fallbackParts.push(`Description: ${metaDesc[1]}`);
    if (ogDesc && ogDesc[1] !== metaDesc?.[1]) fallbackParts.push(`Details: ${ogDesc[1]}`);
    if (fallbackParts.length > 0) {
      const text = fallbackParts.join('\n');
      console.warn(`⚠️ Could only extract meta description (${text.length} chars). JD content may be limited.`);
      return text;
    }

    throw new Error('Page returned no extractable job content (likely a client-rendered SPA with no SSR or JSON-LD).');
  } catch (err) {
    throw new Error(`Fallback fetch failed: ${err.message}`);
  }
}

async function resolveJdText(entry) {
  let jdText = stripJobBoardChrome(String(entry?.jd_text || '').trim());
  if (isNaukriUrl(entry.url) && jdText) {
    jdText = stripNaukriChrome(jdText);
    if (looksLikeNaukriPollution(jdText) || !looksLikeUsableJd(jdText, { minLength: 220 })) {
      jdText = '';
    }
  }
  if (jdText.length >= 200) {
    console.log(`📄 Using stored JD text from database (${jdText.length} chars).`);
    return jdText;
  }

  try {
    let scraped = stripJobBoardChrome(await scrapeJD(entry.url));
    // Indeed serves navigation chrome instead of a 403 page — tailoring on that
    // yields 0% JD coverage, so stop with instructions rather than guessing.
    if (isIndeedUrl(entry.url) && !looksLikeUsableJd(scraped)) {
      throw new IndeedFetchError(indeedManualJdHint(entry.url));
    }
    if (isNaukriUrl(entry.url)) {
      scraped = stripNaukriChrome(scraped);
      if (looksLikeNaukriPollution(scraped) || !looksLikeUsableJd(scraped, { minLength: 220 })) {
        throw new NaukriFetchError(naukriManualJdHint(entry.url));
      }
    }
    if (scraped && scraped.length > jdText.length) {
      return scraped;
    }
    if (jdText.length > 0) {
      console.warn(`⚠️ JD scrape returned limited content; using stored partial JD (${jdText.length} chars).`);
      return jdText;
    }
    return scraped || '';
  } catch (err) {
    if (err?.indeedBlocked || err?.naukriBlocked) throw err;
    if (jdText.length > 0) {
      console.warn(`⚠️ JD scrape failed (${err.message}); using stored partial JD (${jdText.length} chars).`);
      return jdText;
    }
    throw err;
  }
}

function canonicalizeUrl(value) {
  if (!value) return '';
  const raw = String(value).trim();
  if (!raw) return '';
  let next = raw;
  if (next.startsWith('//')) next = `https:${next}`;
  if (!/^https?:\/\//i.test(next) && /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(next)) {
    next = `https://${next}`;
  }
  try {
    const u = new URL(next);
    u.hash = '';
    u.search = '';
    return u.toString();
  } catch {
    return next.split('?')[0];
  }
}

function escapeHtmlCl(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildCoverSenderDetails(c) {
  if (!c || typeof c !== 'object') return '';
  const parts = [];
  const street = [c.street_address, c.address_line1].map((x) => String(x || '').trim()).find(Boolean);
  const cityLine = [c.city_state_zip, c.address_line2, c.city].map((x) => String(x || '').trim()).find(Boolean);
  const loc = String(c.location || '').trim();
  if (street) parts.push(escapeHtmlCl(street));
  if (cityLine) parts.push(escapeHtmlCl(cityLine));
  else if (loc) parts.push(escapeHtmlCl(loc));
  const ph = String(c.phone || '').trim();
  if (ph) parts.push(escapeHtmlCl(ph));
  const em = String(c.email || '').trim();
  if (em) {
    const he = escapeHtmlCl(em);
    parts.push(`<a href="mailto:${he}">${he}</a>`);
  }
  const liRaw = String(c.linkedin || '').trim();
  if (liRaw) {
    const href = /^https?:\/\//i.test(liRaw) ? liRaw : `https://${liRaw.replace(/^\/+/, '')}`;
    parts.push(`<a href="${escapeHtmlCl(href)}">${escapeHtmlCl(liRaw.replace(/^https?:\/\//i, ''))}</a>`);
  }
  const webRaw = String(c.portfolio_url || c.github || c.website || '').trim();
  if (webRaw) {
    const href = /^https?:\/\//i.test(webRaw) ? webRaw : `https://${webRaw.replace(/^\/+/, '')}`;
    const label = webRaw.replace(/^https?:\/\//i, '').replace(/\/$/, '') || 'Portfolio';
    parts.push(`<a href="${escapeHtmlCl(href)}">${escapeHtmlCl(label)}</a>`);
  }
  return parts.join('<br>');
}

function coverLetterBodyToHtml(text) {
  const raw = String(text || '').trim().replace(/\n{3,}/g, '\n\n');
  if (!raw) return '';
  let blocks = raw
    .split(/\n\s*\n/)
    .map((b) => b.replace(/\r/g, '').trim())
    .filter(Boolean);
  if (blocks.length <= 1) {
    blocks = raw
      .split(/\n/)
      .map((b) => b.replace(/\r/g, '').trim())
      .filter(Boolean);
  }
  return blocks
    .slice(0, 3)
    .map((p) => `<p>${escapeHtmlCl(p.replace(/\n+/g, ' '))}</p>`)
    .join('');
}

async function tailorPackage(jd, profile, companyName, passedCompanyType, jobUrl) {
  // Multi-Track Persona Preset Resolution (Track A: Data/Systems vs Track B: Node/Cloud)
  const trackArg = process.argv.find((a) => a.startsWith('--track='))?.split('=')[1]
    || (process.argv.includes('--track-a') ? 'track_a' : (process.argv.includes('--track-b') ? 'track_b' : null));
  const persona = detectPersonaTrack(jd, trackArg, profile);
  console.log(`🎯 Active Persona Track: [${persona.trackName}] (source: ${persona.source}, scores: A=${persona.scoreA}, B=${persona.scoreB})`);

  // Reframe profile with the active track preset before planning & tailoring
  profile = applyPersonaTrackToProfile(profile, persona.trackId, { preserveBullets: true });

  const plan = buildTailoringPlan(jd, profile);
  const jdKeywords = plan.keywords.atsMirror;
  const jdTechKeywords = plan.parsed.jdTech;
  const jdFit = plan.fit;
  const honestKeywords = plan.keywords.honest;
  const gapKeywords = plan.keywords.gaps;
  const atsKeywords = plan.keywords.atsMirror;
  if (gapKeywords.length > 0) {
    console.log(`⚠️ JD gaps (skills OK for ATS; not invented in experience): ${gapKeywords.slice(0, 8).join(', ')}`);
  }
  if (atsKeywords.length > 0) {
    console.log(`✓ JD ATS match terms: ${atsKeywords.slice(0, 12).join(', ')}`);
  }
  console.log(
    `✓ Employer policy: tailor [${plan.tailorIndices.join(',')}] freeze [${plan.preserveIndices.join(',')}] family=${plan.family}`,
  );

  const hfClient = await getHfClient();
  if (hfClient) {
    console.log(`🤖 Generating tailored package with ${HF_MODEL}...`);
  } else if (hfTokenInUse) {
    console.log(`🤖 Using direct Hugging Face API with ${HF_MODEL}...`);
  } else {
    const executed = executeTailoringPlan(plan, profile, {
      jdText: jd,
      companyName,
    });
    console.log(`📈 Offline ATS content score: ${executed.ats_content_score}/100 (target 90+)`);
    const offlinePackage = {
      resume: executed.resume,
      cover_letter: executed.cover_letter,
      jd_gap_keywords: gapKeywords,
      jd_alignment_score: executed.jd_alignment_score,
      ats_content_score: executed.ats_content_score,
      tailoring_plan: plan,
      preserved_snapshot: executed.preservedSnapshot,
    };
    return applyAlignmentGate(offlinePackage, jd, profile, companyName, executed.resume, plan);
  }

  const yearsExp = effectiveYearsOfExperience(profile);
  const experienceDigest = buildExperienceDigestForPrompt(profile?.experience);
  const candidateName = profile?.candidate?.full_name || '';
  const candidateEmail = profile?.candidate?.email || '';
  const candidatePhone = profile?.candidate?.phone || '';
  const cvContext = `Approximate career span from dated roles below: ~${yearsExp} years (only state a number if it matches these dates; never invent more).

Candidate name: ${candidateName}
Candidate email: ${candidateEmail}
Candidate phone: ${candidatePhone}

Active Track: ${persona.trackName} (${persona.trackId})
Headline: ${profile?.narrative?.headline || ''}
Exit story: ${profile?.narrative?.exit_story || ''}
Superpowers: ${(profile?.narrative?.superpowers || []).join(', ')}
Proof points: ${(profile?.narrative?.proof_points || []).map((p) => `${p.name}: ${p.hero_metric}`).join('; ')}

Recent roles — fact base for what you worked on (paraphrase; do not fabricate employers or metrics):
${experienceDigest}`;
  // Tailor ONLY mutable employers from the plan (Quest/INTVERSE/Glidewell/Srijan)
  const rolesToTailor = plan.tailorIndices.length
    ? Math.max(...plan.tailorIndices) + 1
    : Math.min(4, (profile?.experience || []).length);
  const roleDigest = (profile?.experience || []).slice(0, rolesToTailor).map((e, i) => {
    const role = e?.role || e?.title || 'Role';
    const company = e?.company || 'Company';
    const mode = plan.employers[i]?.mode || 'full_tailor';
    return `  Role ${i}: "${role}" at "${company}" [${mode}]`;
  }).join('\n');

  const requestedGcc = process.argv.includes('--gcc');
  const gccDetection = classifyGccOpportunity({
    companyName,
    jdText: jd,
    url: jobUrl,
    requestedGcc,
  });

  const companyType = passedCompanyType || gccDetection.type;
  if (companyType === 'GCC') {
    console.log('\n🏛️  [GCC RESUME ENGINE ACTIVATED] Global Capability Center Detected');
    console.log(`   Target: ${companyName || gccDetection.company || 'Enterprise Captive'}`);
    console.log(`   Signal: ${gccDetection.reason}`);
    console.log('   Optimization: Enterprise Platform Ownership and PAR Scale Metrics (Talent500 Target: 90+)\n');
  }

  let companyTypeRule = '';
  if (companyType === 'GCC') {
    companyTypeRule = `
* GCC (GLOBAL CAPABILITY CENTER) DEDICATED TAILORING ENGINE:
  The target company is a GCC or captive center of a global enterprise (such as Target, Walmart, Lowe's, JPMC, Nike, Goldman Sachs, or similar Fortune 500 firm).
  GCC hiring managers and enterprise ATS parsers evaluate candidates on strict captive benchmarks:
  1. Internal Product and Platform Ownership:
     Frame all engineering work as internal platform and systems ownership.
     Never use vendor, client delivery, or consultancy phrasing (do not say "worked for client", "client requirements", "service delivery", "client deliverables").
     Position Quest/SKF and INTVERSE/Kenvue as high scale core platforms and internal distributed services.
  2. Global Stakeholder Alignment and Architecture Leadership:
     Highlight direct collaboration with global engineering counterparts (such as US and EU architecture and product teams).
     Mention engineering standards, API contracts (REST and GraphQL), RFC reviews, cross team design alignment, and unblocking distributed teams.
  3. Strict PAR and XYZ Metric Structure for Experience Bullets:
      Every rewritten experience bullet must follow the high impact engineering formula:
      [Problem or System Context] + [Specific Low Level Technical Action Taken] + [Quantified Production Result].
      Every bullet must highlight concrete engineering scale, mechanisms, and real-world outcomes:
      for example, sub-100ms p99 write latency under peak load, throughput scale (millions of daily telemetry events at 99.9% availability), deployment acceleration (from ~40m to under 8m), zero transaction data loss, or eliminating database connection pool starvation and lock contention via table partitioning.
      ANTI-AI METRIC RULE: Avoid cliché, repetitive percentage formulas like "reduced latency by 40%", "cut CPU load by 35%", "decreased failures by 85%". Focus on specific root-cause engineering actions and believable scale.
   4. Enterprise Skills Categorization:
     Organize core competencies into clear enterprise taxonomy blocks:
     * Programming and Runtimes
     * Databases and In Memory Caching
     * Cloud and Distributed Systems Architecture
     * SRE, Observability and Performance Tuning
  5. High Concurrency and Zero Data Loss:
     Emphasize data integrity, connection pooling (PgBouncer), declarative table partitioning, idempotent event ingestion, and resilient retry mechanisms against peak bursts.`;
  } else if (companyType === 'Services') {
    companyTypeRule = `
- IT Services / Consulting Adaptation: The target company is an IT services/consulting/outsourcing firm. Customize the summary, competencies, and experience bullets to emphasize:
  1. Multi-project delivery, strong execution under tight timelines, and client satisfaction.
  2. Adherence to service-level agreements (SLAs), client requirements gathering, and cross-functional agile coordination.
  3. Adaptability to work across diverse technologies, domains, and codebases based on client project needs.
  4. Strong client-facing communication and resourcefulness in scaling systems or fixing client issues.`;
  }

  const prompt = `
You are a senior technical writer who produces concise, professional business correspondence.

GLOBAL RULES:
- NO buzzwords: passion, leveraging, synergies, robust, seamless, cutting-edge, proven track record
- NO AI-sounding phrases
- Individual Ownership (I, not We): Position all technical achievements, summaries, and cover letters as direct personal contributions. Never use team-oriented language like "we", "our", "us", "assisted with", "participated in", or "worked in a team to". Use first-person singular "I" or strong active verbs (e.g. "I built...", "I engineered...", "Architected...", "Designed...") to show individual ownership of the work.
- JD-FIRST (non-negotiable): Detected family=${plan.family}; title=${plan.displayTitle}. Summary, skills, AND experience bullets must use THIS JD's stack (exact wording). If the JD is .NET/C#/Azure, the resume must read .NET/C#/Azure — not TypeScript/FastAPI. If the JD is C++/Linux, lead with C++/Linux. Off-JD languages get dropped. Cover letter maps this posting — no calendar date.
- 100% JD-Alignment (ATS-FIRST): Mirror THIS posting's tech in Summary, Core Competencies, and tailored experience using exact JD wording. Do not default to a Node/TS dump. Still never invent employers or fake percentage metrics that are not in the digest.
- JD ONLY: If this JD is AWS/backend/platform and does NOT require LLM/RAG/ML as a core skill, do NOT add ChromaDB, embeddings, Claude/GPT/Llama, "LLM-parsed", or AI-feature bullets. "AI-assisted coding" as a nice-to-have is NOT permission to rewrite the resume as AI engineering.
- NO decorative arrows (▸ → ⇒) anywhere in resume text — plain sentences only.
- NO em dashes (—) or en dashes (–) anywhere in the resume text or cover letter — never use em dashes; use natural commas, colons, or standard hyphens (-) so it reads as authentic, hand-typed English.
- Use short sentences, active voice, specific numbers where they appear in the digest
- Lead with substance, not filler${companyTypeRule}
- Highlight Applied AI & GenAI/LLM: Only if THIS posting's own requirements mention AI/LLM/RAG (ignore Naukri "Similar jobs" chrome). Then weave digest-proven AI work into summary/competencies. Never paste FastAPI/SSE/LLM onto a role whose digest does not contain that work.
- Freelance / Contract / Temporary Role Adaptation: If the JD indicates a freelance, contract, or temporary role, adapt the summary and cover letter to emphasize high autonomy, rapid team integration, immediate contribution, and deliverables-oriented execution. DO NOT change the candidate's existing job titles on the resume to "Freelance" or "Contractor". Keep professional titles (e.g., "Senior Software Engineer") as-is. Avoid adding clunky "doing freelancing" or "freelancing work" phrasing.
- CRITICAL ATS OPTIMIZATION (90+ ATS Score Target): Maximize exact keyword matching using JD wording (PostgreSQL not Postgres). Experience bullets should carry THIS JD's stack terms. Do not keep TypeScript/React/FastAPI on a posting that did not ask for them.
- CRITICAL — QUANTIFIED IMPACT (90+ target): Enforce authentic quantification. Wherever a realistic metric is present in the candidate's experience digest (latency thresholds, throughput scale, uptime, deployment times), preserve and highlight it. Never invent formulaic percentage improvements ("cut latency by 40%").
- CRITICAL — VERB VARIETY: Start each bullet with a unique, strong action verb (e.g., architected, engineered, streamlined, deployed, accelerated). Avoid repeating the same verb in consecutive bullet points.

DEEP ARCHITECTURAL REFRAMING & HIRING MANAGER PSYCHOLOGY (CRITICAL):
- Active Target Track: ${persona.trackName} (${persona.trackId})
- FIRST-PRINCIPLES ARCHITECTURE OVER KEYWORD WEAVING:
  Do NOT merely append or stitch keywords to generic sentences. Reframe the candidate's actual engineering experience through the lens of THIS role's architectural demands:
  ${persona.trackId === 'track_a' ? `* TRACK A (Linux, Python & Distributed Data Platform):
    - Quest (SKF Telemetry Platform): Focus on the in-house telemetry ingestion engine on Linux, handling tens of millions of high-frequency events daily into PostgreSQL at 99.9% uptime.
    - Highlight low-level mechanisms: PgBouncer in transaction pooling mode, declarative time-bucket table partitioning, autovacuum scale factor tuning to eliminate table bloat, query plan profiling, eliminating lock contention under peak batch ingest bursts, and cutting p99 write latency from 3.8s down to <110ms.
    - Zero vendor crutches: emphasize building in-house scalable systems rather than superficial vendor wrappers.
    - INTVERSE (Kenvue): High-throughput Python microservices, multiprocessing workers, Pydantic validation schemas, and Redis caching.
    - Glidewell: RedHat Linux SRE, distributed telemetry tracing (ELK), database connection pooling, and SQL optimization.` : `* TRACK B (Node.js, TypeScript & Cloud Microservices):
    - Quest (SKF Lubrication Cloud): Focus on event-driven microservices: Node.js event-loop optimization, deploying Node.js worker threads and stream pipelines to cut container memory footprint on high-throughput queues, Redis multi-tier caching for hot device metadata, sub-100ms p99 API latency, Docker/LXC deployment acceleration (from ~40m to under 8m), and API contracts/mentorship.
    - INTVERSE (Kenvue): Reusable TypeScript components, streaming backend APIs, and Terraform/Jenkins CI/CD automation.
    - Glidewell: Resilient third-party integrations, tenacity-based exponential backoff, and enterprise WFM systems.`}
- HIRING MANAGER PSYCHOLOGY (What broke, what was fixed):
  Engineers and Hiring Managers care about root-cause operational solutions, not marketing fluff.
  Structure bullets using the Senior Engineering Formula:
  [System Scope & Context] + [Specific Low-Level Mechanism / Engineering Action] + [Quantified Production Outcome / Latency / Scale Metric]
- STRICT 1-PAGE DENSITY BUDGET:
  Output must strictly fit on a single-page A4 format without overflowing.
  - Return exactly 3 to 4 impactful bullets per role for the top 4 roles (indices 0, 1, 2, 3).
  - Keep each bullet punchy, active, and dense (1-2 lines maximum).
  - Summary must be exactly 3-4 lines, under 85 words.
- STEM DEGREE NOTATION:
  Candidate holds Master of Computer Applications (MCA) and Bachelor of Computer Applications (BCA).
  Ensure all degree references preserve the formal " — STEM" accredited designation.


TASK:
1. RESUME TAILORING — every output field MUST be aligned to the JD below:

   a) **Professional summary** (resume.summary): EXACTLY 3–4 lines as ONE JSON string with \\n between lines.
      - SENIOR TONE (kadak): candidate is a Senior Software Engineer with 7+ years — write like it.
      - Line 1: Senior title (match JD: SSE / Senior Full-Stack / Senior Backend) + years + named JD stack. Ownership language ("owning", "leading"), not soft filler.
      - Line 2: Architecture / systems depth mapped to JD (microservices, cloud, APIs, AI if relevant) with hard outcomes from digest.
      - Line 3: Reliability + SDLC ownership (reviews, tests, CI, mentoring) — NEVER weak lines like "collaborate with product partners".
      - Line 4 (optional): concrete stack closer or measurable impact bias.
      - Example: if THIS JD says ".NET, C#, Azure Functions" → summary names honest overlap (Kafka, telemetry, APIs, PostgreSQL) and skills list the JD stack. If THIS JD says "React, Node.js, PostgreSQL" → summary MUST mention React, Node.js, PostgreSQL.
      - Do NOT write a TypeScript/FastAPI/React summary for a C++ or .NET posting.
      - Total under ~90 words. No bullet characters. No clichés (passionate, results-oriented, leveraged, spearheaded).

   b) **Core competencies** (resume.core_competencies): 10-14 items — NEVER sparse.
      - Include EVERY major JD tech term (React, TypeScript, Node.js, NestJS, Azure, Docker, PostgreSQL, REST, LLM if mentioned).
      - Mix exact JD tool names with transferable labels (e.g. "RESTful API Design", "CI/CD Pipelines", "Unit & Integration Testing").
      - ATS matching: list the full JD stack. NEVER paste soft-skill or prose phrases from the JD.

   c) **Experience bullets** (resume.experience): Rewrite bullets ONLY for full_tailor roles (indices ${plan.tailorIndices.join(', ') || '0-3'}).
      Do NOT rewrite preserve_verbatim roles (${plan.preserveIndices.join(', ') || '4+'}). Return those keys as empty arrays.
      Return as an OBJECT keyed by role index, each with 4 tailored bullets for the full_tailor roles only. Use senior tone for Quest/INTVERSE/Glidewell/Srijan.
${roleDigest}
      BULLET RULES — CAREER PROGRESSION & LEVELING CURVE (CHRONOLOGICAL MATURITY):
      - CHRONOLOGICAL TRUTH: NEVER place a technology into a role that predates its public release date (e.g. Bun was released in 2022, ChromaDB in 2023, ChatGPT in late 2022 — never put them into older roles like Artisanssoft or Rubico).
      - SENIOR / LEAD (Quest Global, INTVERSE, Glidewell — 5–7+ yrs):
        Full technical ownership & systems depth: Architected, Scaled, Diagnosed, Shipped, Mentored, Hardened, Instituted.
        Latency SLAs (sub-100ms p99), multi-tier Redis caching, PostgreSQL partitioning, ELK tracing, code review standards.
      - MID-LEVEL (Srijan, Athena & Tully Pte, Rubico IT — 1–4 yrs):
        Competent independent feature delivery: Developed, Built, Implemented, Integrated, Provisioned, Automated.
        Multi-tenant services, MongoDB/SQL schemas, RESTful APIs, ETL migrations. Never claim Staff architecture or mentoring.
      - ASSOCIATE / JUNIOR (Artisanssoft / Associate Developer — 0–1 yr):
        Hands-on feature implementation & learning under guidance: Developed, Built, Implemented, Contributed to, Supported.
        Payment endpoints, desktop/mobile UI, bug fixes, unit testing.
        NEVER use Architected, Mentored, Led, Spearheaded, or claim organizational ownership on an Associate role.
      - LinkedIn formula: [Strong verb] + [scope/system] + [tech from THAT role's digest] + [outcome/metric from digest]
      - SENIOR GOOD: "Architected event-driven microservices on Node.js/Python, cutting infra cost 30%." / "Owned AWS right-sizing and autoscaling, protecting 99.95% uptime." / "Led peer review and mentoring that raised SDLC quality across the squad."
      - MID GOOD: "Developed Node.js multi-tenant APIs serving client platforms." / "Built MongoDB schemas and REST endpoints for deliverables." / "Implemented payment gateway integrations processing 1,000+ daily transactions."
      - ASSOCIATE GOOD: "Built responsive user interfaces and customer-facing layouts." / "Implemented backend endpoints for payment gateways using Node.js and Express." / "Assisted with third-party authentication and API integrations."
      - BAD (all employers): "Worked on APIs." / "Helped the team." / "Assisted with deployments." / first-person essays
      - Ban openings everywhere: Helped, Assisted, Worked on, Responsible for, Duties included
      - JD-HONEST: keep digest tools (Node.js, TypeScript, PostgreSQL, AWS, Docker). You may add a JD synonym that is the same tool (Postgres→PostgreSQL). NEVER swap Express→NestJS, AWS→Azure, React→Angular, or invent FastAPI/SSE/LLM on a role that did not use them.
      - NEVER invent fake percentage metrics or employers; never append spam like "applying X in production"
      - Each bullet MUST include at least one metric from the digest when the source bullet has one; never fabricate numbers
      - Start each bullet with a UNIQUE action verb — no two bullets may share the same opening verb
      - NEVER repeat the same action verb anywhere in the resume (not just at the start) — max 1 use per verb document-wide
      - NEVER repeat any non-JD word twice in the same sentence; swap the second occurrence for a synonym
      - Avoid overused verbs: implemented, developed, designed, built — use at most once each in the full resume
      - NEVER emit orphan fragments ("Logic into…", "Integrity through…", "Authentication flows…") — keep each idea as ONE complete sentence
      - Parallel grammar: "Engineered X and built Y" — never "and building"
      - Older multi-year roles (e.g. ~2 years) still get 3–4 complete professional bullets from digest facts
      - Connect each bullet directly to a JD requirement so TA/HR sees an ATS match
      - SELF-CHECK before output: scan for junior tone, repeated verbs, orphan fragments, weak summary; rewrite until clean

2. COVER LETTER (body only — template adds "Dear Hiring Manager," and "Sincerely,"):
   - Return ONLY the letter body: NO salutation, NO sign-off
   - Under 150 words total. Exactly 3 paragraphs separated by a single \\n\\n. No extra blank lines.
   - Do not pad with filler or repeated closings.
   - Tone: first person, formal. Prefer "I am writing...", "The posting emphasizes..."
   - Para 1 (2 sentences): Interest at ${companyName}; reference a concrete JD requirement
   - Para 2 (2-3 sentences): Map experience to JD requirements with tools and outcomes
   - Para 3 (1-2 sentences): Closing and next steps (e.g. welcoming an interview or expressing interest in next steps). Do NOT restate the candidate's name, email, phone number, location, or contact details in the body, as they are already printed in the header.

JD ATS ALIGNMENT — skills/competencies list TARGET STACK; experience prefers PROVEN terms:
${formatHonestKeywordBlock(honestKeywords, gapKeywords)}

JD:
${jd.substring(0, 4000)}

My Context:
${cvContext}

OUTPUT FORMAT (JSON ONLY — no markdown fences):
{
  "resume": {
    "summary": "Line1 with JD tech\\nLine2 with JD domains\\nLine3 with outcomes",
    "core_competencies": ["React.js", "Node.js", "PostgreSQL", "Docker", ...],
    "experience": {
      "0": ["bullet 1 with JD tech...", "bullet 2...", "bullet 3...", "bullet 4..."],
      "1": ["bullet 1 with JD tech...", "bullet 2...", "bullet 3...", "bullet 4..."],
      "2": ["bullet 1 with JD tech...", "bullet 2...", "bullet 3...", "bullet 4..."],
      "3": ["bullet 1 with JD tech...", "bullet 2...", "bullet 3...", "bullet 4..."]
    }
  },
  "cover_letter": "para1\\n\\npara2\\n\\npara3"
}
  `;

  const messages = [
    { role: "system", content: "You are a senior technical recruiter writer. Output ONLY valid JSON. Every resume bullet must pass a Senior Software Engineer / LinkedIn professionalism bar for a 7+ year engineer — never junior task lists." },
    { role: "user", content: prompt }
  ];

  let data = null;
  let lastError = null;
  let response = null;

  async function tryHfModel(modelName) {
    let rawResponse;
    if (hfClient) {
      rawResponse = await hfClient.chatCompletion({
        model: modelName,
        messages,
        max_tokens: 3000,
        temperature: 0.2
      });
    } else {
      rawResponse = await callHfChatViaHttp(messages, modelName);
    }
    
    if (!rawResponse || !rawResponse.choices || !rawResponse.choices[0] || !rawResponse.choices[0].message) {
      throw new Error(`Empty or malformed response from Hugging Face model: ${modelName}`);
    }
    
    const content = rawResponse.choices[0].message.content;
    const jsonStr = content.substring(content.indexOf('{'), content.lastIndexOf('}') + 1);
    const parsed = robustJsonParse(jsonStr);
    return { data: parsed, response: rawResponse };
  }

  // Phase 1: Hugging Face primary (cheap / included credits)
  if (hfClient || hfTokenInUse) {
    try {
      const result = await tryHfModel(HF_MODEL);
      data = result.data;
      response = result.response;
      console.log(`✅ Successfully generated tailored CV using HF ${HF_MODEL}.`);
      lastError = null;
    } catch (err) {
      console.warn(`⚠️ HF primary ${HF_MODEL} failed: ${err.message}`);
      lastError = err;
      if (HF_MODEL === 'MiniMaxAI/MiniMax-M2.7') {
        const hfSecondary = 'Qwen/Qwen2.5-72B-Instruct';
        try {
          const result = await tryHfModel(hfSecondary);
          data = result.data;
          response = result.response;
          console.log(`✅ HF secondary succeeded: ${hfSecondary}`);
          lastError = null;
        } catch (fbErr) {
          console.warn(`⚠️ HF secondary ${hfSecondary} failed: ${fbErr.message}`);
          lastError = fbErr;
        }
      }
    }
  }

  // Phase 2: Paid fallbacks ONLY when HF is dry / errored (or GitHub Models era is gone).
  // OpenRouter → DeepSeek → Groq → Together → ModelScope → Gemini
  if (!data || lastError) {
    try {
      const fb = await callFirstAvailableFallback({ messages, maxTokens: 3000, temperature: 0.2 });
      const content = fb.content;
      const jsonStr = content.substring(content.indexOf('{'), content.lastIndexOf('}') + 1);
      data = robustJsonParse(jsonStr);
      response = fb.data;
      console.log(`✅ Fallback LLM succeeded after HF/GitHub exhaustion: ${fb.provider}.`);
      lastError = null;
    } catch (msErr) {
      console.warn(`⚠️ Fallback LLM providers failed: ${msErr.message}`);
      lastError = msErr;
    }
  }

  if (!data) {
    const allowDeterministic =
      process.env.CAREER_OPS_ALLOW_DETERMINISTIC_TAILOR === '1'
      || process.env.CI === 'true'
      || Boolean(process.env.GITHUB_ACTIONS);
    if (!allowDeterministic) {
      throw lastError || new Error('Failed to generate tailored CV from all providers.');
    }
    console.warn(
      `⚠️ All LLMs failed — continuing with deterministic plan-only tailor.\n`
      + `   Last error: ${lastError ? lastError.message : 'none'}\n`
      + `   Tip: set OPENROUTER_API_KEY or DEEPSEEK_API_KEY or GEMINI_API_KEY in GitHub Actions secrets.`,
    );
    data = {
      resume: { summary: '', core_competencies: [], experience: {} },
      cover_letter: '',
    };
  }

  const y = calculateYearsOfExperience(profile?.experience);
  if (data?.resume?.summary) {
    data.resume.summary = normalizeResumeSummaryPlain(data.resume.summary, y);
  }
  // Normalize experience: AI may return object {"0":[...], "1":[...]} or flat array
  // renderExperience handles both, so we pass through as-is
  if (data?.resume?.experience) {
    const exp = data.resume.experience;
    if (typeof exp === 'object' && !Array.isArray(exp)) {
      debugLog(`[DEBUG] AI returned multi-role experience: ${Object.keys(exp).length} roles`);
    } else if (Array.isArray(exp)) {
      debugLog(`[DEBUG] AI returned flat experience array: ${exp.length} bullets (legacy single-role)`);
    }
  }

  if (data?.resume) {
    const llmDraft = JSON.parse(JSON.stringify(data.resume));

    // Plan-driven execution: deterministic summary/competencies/experience with selective employers.
    // LLM draft is kept only as a comparison candidate + optional summary/cover hint.
    const executed = executeTailoringPlan(plan, profile, {
      jdText: jd,
      companyName,
      llmSummary: data.resume.summary,
      llmCoverLetter: data.cover_letter,
    });

    // Merge any strong LLM bullets for mutable roles that still look thin
    if (llmDraft.experience && typeof llmDraft.experience === 'object' && !Array.isArray(llmDraft.experience)) {
      let mergedThin = false;
      for (const idx of plan.tailorIndices) {
        const key = String(idx);
        const llmBullets = Array.isArray(llmDraft.experience[key]) ? llmDraft.experience[key] : [];
        const cur = Array.isArray(executed.resume.experience[key]) ? executed.resume.experience[key] : [];
        if (llmBullets.length >= 3 && cur.length < 3) {
          executed.resume.experience[key] = normalizeExperienceBulletList(
            llmBullets.slice(0, 5),
            `${profile.experience?.[idx]?.company || ''} ${profile.experience?.[idx]?.role || ''}`,
          );
          mergedThin = true;
        }
      }
      executed.resume = restorePreservedEmployers(executed.resume, executed.preservedSnapshot);
      if (mergedThin) {
        const { resume: rePolished } = polishTailoredResume(
          executed.resume,
          profile?.experience || [],
          {
            jdAlignScore: executed.jd_alignment_score || 0,
            allowSyntheticMetrics: false,
            preserveRoleIndices: plan.preserveIndices,
          },
        );
        executed.resume = restorePreservedEmployers(rePolished, executed.preservedSnapshot);
      }
      executed.resume = scrubGapToolsFromMutableRoles(executed.resume, plan, profile);
      executed.resume = scrubInventedStackFromMutableRoles(executed.resume, plan, profile);
      executed.resume = restorePreservedEmployers(executed.resume, executed.preservedSnapshot);
    }

    data.resume = executed.resume;
    data.cover_letter = executed.cover_letter || data.cover_letter;
    data.jd_alignment_score = executed.jd_alignment_score;
    data.jd_gap_keywords = gapKeywords;
    data.ats_content_score = executed.ats_content_score;
    data.tailoring_plan = plan;
    data.preserved_snapshot = executed.preservedSnapshot;

    console.log(
      `🎯 JD ATS alignment: ${executed.jd_alignment_score}% (plan family=${plan.family}; frozen roles=${plan.preserveIndices.length})`
    );
    if (gapKeywords.length > 0) {
      console.log(`ℹ JD gap stack listed in competencies only (not experience): ${gapKeywords.slice(0, 8).join(', ')}`);
    }

    const audit = auditResumeQuality(data.resume);
    console.log(`📈 Estimated ATS content score: ${executed.ats_content_score}/100 (target 90+)`);
    if ((executed.ats_content_score ?? 0) < 90) {
      console.warn(`⚠ ATS score ${executed.ats_content_score} below 90 — alignment gate will re-polish or fail`);
    }
    if (audit.repeatedVerbs.length > 0) {
      console.warn(`⚠ Remaining repeated verbs: ${audit.repeatedVerbs.join(', ')}`);
    }
    if (audit.repeatedWords.length > 0) {
      console.warn(`⚠ Remaining repeated words: ${audit.repeatedWords.join(', ')}`);
    }
    if (audit.withoutMetrics > 0 && audit.totalBullets > 0) {
      const pct = Math.round(((audit.totalBullets - audit.withoutMetrics) / audit.totalBullets) * 100);
      console.log(`📈 Quantified impact coverage: ${pct}% of bullets (${audit.totalBullets - audit.withoutMetrics}/${audit.totalBullets})`);
    }

    return applyAlignmentGate(data, jd, profile, companyName, llmDraft, plan);
  }

  return data;
}

/** Compare source / LLM / aligned resumes; keep the strongest honest candidate or throw. */
function applyAlignmentGate(data, jd, profile, companyName, llmDraft, plan = null) {
  const activePlan = plan || data.tailoring_plan || buildTailoringPlan(jd, profile);
  let working = data.resume;

  // Repair pass when mutable-role coverage is weak
  let mutable = measureMutableRoleCoverage(
    working,
    activePlan,
    [
      ...(activePlan.keywords.weave || []),
      ...(activePlan.keywords.honest || []),
      ...(activePlan.keywords.domain || []),
    ],
  );
  const minRatio = activePlan.validation?.mutableCoverageMin ?? 0.45;
  if (mutable.matchRatio < minRatio) {
    console.warn(
      `⚠ Mutable-role JD coverage ${mutable.score}% < ${Math.round(minRatio * 100)}% — running repair pass`,
    );
    working = repairTailoredResume(working, activePlan, profile, jd);
    const repaired = executeTailoringPlan(activePlan, profile, {
      jdText: jd,
      companyName,
      llmSummary: working.summary,
      llmCoverLetter: data.cover_letter,
    });
    working = repaired.resume;
    data.preserved_snapshot = repaired.preservedSnapshot;
    mutable = measureMutableRoleCoverage(
      working,
      activePlan,
      [...(activePlan.keywords.honest || []), ...(activePlan.keywords.domain || [])],
    );
  }

  // Freeze restore before gate
  if (data.preserved_snapshot) {
    working = restorePreservedEmployers(working, data.preserved_snapshot);
  }
  data.resume = working;
  data.tailoring_plan = activePlan;
  data.mutable_role_coverage = mutable;

  const alignment = validateResumeAlignment({
    jdText: jd,
    profile,
    sourceResume: buildSourceResumeFromProfile(profile, jd),
    llmDraft: llmDraft || data.resume,
    finalResume: data.resume,
    meta: { company: companyName || '' },
    plan: activePlan,
    preservedSnapshot: data.preserved_snapshot,
  });
  printAlignmentConfirmation(alignment);
  data.alignment_confirmation = alignment;
  data.resume = alignment.selectedResume || data.resume;
  if (data.preserved_snapshot) {
    data.resume = restorePreservedEmployers(data.resume, data.preserved_snapshot);
  }
  if (alignment.selected?.ats != null) {
    data.ats_content_score = alignment.selected.ats;
  }
  if (alignment.selected?.honestCoverage != null) {
    data.jd_alignment_score = alignment.selected.honestCoverage;
  }

  // Hard fail on frozen-role drift or keyword-sprinkle trap (rich skills, empty mutable experience)
  const frozen = assertPreservedEquality(data.resume, data.preserved_snapshot || {});
  if (!frozen.pass) {
    alignment.verdict = 'FAIL';
    alignment.reasons = [
      ...(alignment.reasons || []),
      `Frozen employers changed: ${frozen.mismatches.map((m) => m.roleIndex).join(', ')}`,
    ];
  }
  const compsAlign = measureJdAlignment(
    { core_competencies: data.resume?.core_competencies || [] },
    activePlan.keywords.atsMirror || [],
  );
  mutable = measureMutableRoleCoverage(
    data.resume,
    activePlan,
    [
      ...(activePlan.keywords.weave || []),
      ...(activePlan.keywords.honest || []),
      ...(activePlan.keywords.domain || []),
    ],
  );
  data.mutable_role_coverage = mutable;
  if (compsAlign.matchRatio >= 0.7 && (mutable.roleHitRatio ?? 0) < 0.5 && activePlan.tailorIndices.length) {
    alignment.verdict = 'FAIL';
    alignment.reasons = [
      ...(alignment.reasons || []),
      `Keyword sprinkle trap: competencies ${compsAlign.score}% but only ${mutable.rolesWithHit}/${activePlan.tailorIndices.length} mutable roles carry JD terms`,
    ];
  }
  const minMutable = activePlan.validation?.mutableCoverageMin ?? 0.35;
  if (mutable.matchRatio < minMutable && activePlan.tailorIndices.length) {
    alignment.verdict = 'FAIL';
    alignment.reasons = [
      ...(alignment.reasons || []),
      `Mutable-role JD coverage ${mutable.score}% below floor ${Math.round(minMutable * 100)}%`,
    ];
  }

  // Hard push: JD keywords must land in resume text at 94%+ (100 looks fake).
  {
    const atsKws = activePlan.keywords?.atsMirror?.length
      ? activePlan.keywords.atsMirror
      : [
          ...(activePlan.keywords?.honest || []),
          ...(activePlan.keywords?.domain || []),
        ];
    const pushed = forceJdKeywordCoverage(data.resume, atsKws, {
      target: JD_ALIGNMENT_TARGET,
      maxPasses: 5,
      sourceExperience: Array.isArray(profile?.experience) ? profile.experience : [],
      weaveRoleIndices: activePlan.tailorIndices,
      bulletKeywords: activePlan.keywords?.weave?.length
        ? activePlan.keywords.weave
        : activePlan.keywords?.honest || atsKws,
    });
    data.resume = pushed.resume;
    if (data.preserved_snapshot) {
      data.resume = restorePreservedEmployers(data.resume, data.preserved_snapshot);
    }
    data.resume = scrubGapToolsFromMutableRoles(data.resume, activePlan, profile);
    data.resume = scrubInventedStackFromMutableRoles(data.resume, activePlan, profile);
    if (data.preserved_snapshot) {
      data.resume = restorePreservedEmployers(data.resume, data.preserved_snapshot);
    }
    data.jd_alignment_score = pushed.alignment.score;
    data.jd_alignment_matched = pushed.alignment.matched;
    data.jd_alignment_missing = pushed.alignment.missing;
    console.log(
      `🎯 JD keyword coverage after push: ${pushed.alignment.score}% (target ${JD_ALIGNMENT_TARGET}+, passes=${pushed.passes})`,
    );
    if (pushed.alignment.score < JD_ALIGNMENT_TARGET) {
      console.warn(
        `⚠ JD coverage ${pushed.alignment.score}% still below ${JD_ALIGNMENT_TARGET}%. Missing: ${(pushed.alignment.missing || []).slice(0, 12).join(', ')}`,
      );
    }
  }

  // Never inject AI/LLM/RAG fluff into non-AI JDs; strip decorative arrows (AI tells).
  data.resume = stripUnsolicitedAiFromResume(data.resume, jd);
  if (typeof data.resume?.summary === 'string') {
    data.resume.summary = scrubSummaryKeywordParenSpam(scrubResumeArtifacts(data.resume.summary));
  }

  data.cover_letter = finalizeCoverLetter({
    llmText: data.cover_letter,
    plan: activePlan,
    profile,
    companyName,
    jdText: jd,
    resume: data.resume,
  });

  // Generate the JD-tailored resume even when coverage is below the floor.
  // Shortfalls are warnings — never block the deliverable the user asked for.
  if (alignment.verdict !== 'PASS') {
    console.warn(
      `⚠ Alignment warnings — resume still generated:\n${(alignment.reasons || []).map((r) => `  - ${r}`).join('\n')}`
    );
    // Fall back to the strongest available resume so the user always gets output.
    if (!data.resume || typeof data.resume !== 'object') {
      data.resume = alignment.selectedResume || llmDraft || buildSourceResumeFromProfile(profile, jd);
    }
    data.alignment_confirmation = alignment;
  }
  data.activeProfile = profile;
  return data;
}

// Main Logic
(async () => {
  try {
    await checkSync();

    let jobId = null;
    let entry = { url: '', company: 'Direct Application', title: 'Job via URL' };

    if (/^https?:\/\//.test(idOrUrl)) {
      console.log("🔗 Direct URL detected. Searching database...");
      entry.url = idOrUrl;
      try {
        const [jobRecord] = await sql`
          SELECT id, user_id, url, company, title, company_type, jd_text
          FROM jobs
          WHERE url = ${idOrUrl} AND user_id = ${userId}
          LIMIT 1
        `;
        if (jobRecord) {
          entry = jobRecord;
          console.log(`📎 Found existing job in DB: id=${entry.id}, company=${entry.company}`);
        } else {
          const u = new URL(idOrUrl);
          const hostname = u.hostname.toLowerCase();
          const pathname = u.pathname;
          if (hostname.includes("smartrecruiters.com")) {
            const match = pathname.match(/\/([^/]+)\/[0-9a-zA-Z\-_]+/);
            if (match && match[1] && match[1] !== "jobs") entry.company = match[1];
          } else if (hostname.includes("greenhouse.io") || hostname.includes("ashbyhq.com") || hostname.includes("lever.co")) {
            const parts = pathname.split("/").filter(Boolean);
            if (parts[0] && parts[0] !== "jobs" && parts[0] !== "job-boards") entry.company = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
            else if (parts[1]) entry.company = parts[1].charAt(0).toUpperCase() + parts[1].slice(1);
          } else if (hostname.includes("myworkdayjobs.com") || hostname.includes("ripplehire.com") || hostname.includes("bamboohr.com")) {
            const sub = hostname.split(".")[0];
            if (sub && sub !== "jobs" && sub !== "careers" && sub !== "usource") entry.company = sub.charAt(0).toUpperCase() + sub.slice(1);
          } else if (hostname.includes("linkedin.com")) {
            entry.company = null;
          } else {
            const hostParts = hostname.replace(/^(jobs|careers|app|www)\./, "").split(".");
            if (hostParts.length >= 2) {
              entry.company = hostParts[0].charAt(0).toUpperCase() + hostParts[0].slice(1);
            }
          }
        }
      } catch (e) {
        console.warn('DB lookup failed for URL:', e.message);
      }
    } else {
      jobId = Number.parseInt(String(idOrUrl), 10);
      if (!Number.isFinite(jobId)) {
        throw new Error(`Invalid job id: ${idOrUrl}`);
      }
      
      // If the ID is a small number (e.g., from rank output), try to resolve it from the mapping file
      if (jobId < 1000 && fs.existsSync('data/current_eval.json')) {
        try {
          const mapping = JSON.parse(fs.readFileSync('data/current_eval.json', 'utf8'));
          if (mapping[jobId] && mapping[jobId].url) {
            console.log(`📎 Resolved index ${jobId} to URL: ${mapping[jobId].url}`);
            const resolvedUrl = mapping[jobId].url;
            // Now lookup by URL
            const [jobRecord] = await sql`
              SELECT id, user_id, url, company, title, company_type, jd_text, jd_text
              FROM jobs
              WHERE url = ${resolvedUrl} AND user_id = ${userId}
              LIMIT 1
            `;
            if (jobRecord) {
              entry = jobRecord;
            } else {
               // Fallback if not found in db, just use the mapping info
               entry = { url: resolvedUrl, company: mapping[jobId].company, title: mapping[jobId].title };
            }
          }
        } catch (err) {
          console.warn('Failed to parse current_eval.json mapping:', err.message);
        }
      }

      // If the ID is a small number but we don't have a mapping file (common in GitHub Actions),
      // interpret it as a 1-based index into the user's ranked job list.
      if (!entry.url && jobId > 0 && jobId < 1000) {
        const offset = Math.max(0, jobId - 1);
        const [jobRecord] = await sql`
          SELECT id, user_id, url, company, title, company_type, jd_text
          FROM jobs
          WHERE user_id = ${userId}
          ORDER BY (score IS NULL) ASC, score DESC, created_at DESC
          OFFSET ${offset}
          LIMIT 1
        `;
        if (jobRecord) {
          console.log(`📎 Resolved index ${jobId} to job: ${jobRecord.company} — ${jobRecord.title}`);
          entry = jobRecord;
        }
      }

      // If entry still empty (not resolved from map), try direct DB lookup by ID
      if (!entry.url) {
        const [jobRecord] = await sql`
          SELECT id, user_id, url, company, title, company_type, jd_text
          FROM jobs
          WHERE id = ${jobId} AND user_id = ${userId}
        `;
        if (!jobRecord) throw new Error(`Job ID ${idOrUrl} not found in database.`);
        entry = jobRecord;
      }
    }

    // Debug: log what we have
    debugLog(`[DEBUG] Entry resolved: id=${entry?.id}, company=${entry?.company}`);

    const [profileRow] = await sql`SELECT resume_context, hf_token FROM user_profiles WHERE user_id = ${userId}`;
    if (!profileRow) throw new Error(`Profile not configured for user ${userId}. Please setup via the Dashboard Settings.`);

    const rawProfile = profileRow.resume_context;
    let profile = rawProfile;
    const { profile: hydratedProfile, hydrated, educationRepaired, sources } = hydrateResumeProfile(profile);
    profile = hydratedProfile;
    if (typeof rawProfile === 'string' || rawProfile?.resume_context || rawProfile?.profile) {
      console.log('🧩 Normalized serialized/nested resume_context from database.');
    }
    if (hydrated) {
      console.log(`💧 Hydrated profile from: ${sources.join(', ')}`);
    }
    if (educationRepaired) {
      console.log('🎓 Repaired corrupted education date fields in profile.');
    }
    if (hydrated || educationRepaired) {
      try {
        await sql`
          UPDATE user_profiles
          SET resume_context = ${JSON.stringify(hydratedProfile)}::jsonb, updated_at = CURRENT_TIMESTAMP
          WHERE user_id = ${userId}
        `;
        console.log('💾 Synced profile fixes back to database.');
      } catch (syncErr) {
        console.warn(`⚠ Could not persist hydrated profile: ${syncErr.message}`);
      }
    }

    // Debug profile data
    debugLog(`[DEBUG] Profile loaded: hasExperience=${Array.isArray(profile?.experience)}, expCount=${profile?.experience?.length || 0}, hasEducation=${Array.isArray(profile?.education)}, eduCount=${profile?.education?.length || 0}`);
    debugLog(`[DEBUG] Profile narrative: headline="${profile?.narrative?.headline || 'N/A'}", hasSuperpowers=${Array.isArray(profile?.narrative?.superpowers)}, superpowersCount=${profile?.narrative?.superpowers?.length || 0}`);
    if (!Array.isArray(profile?.experience) || profile.experience.length === 0) {
      throw new Error(
        `Profile incomplete for user ${userId}: no experience entries were found after normalization. `
        + 'Open Dashboard → Settings, import/save the resume, then retry tailor --deep. '
        + 'Tailoring stopped before calling an LLM because alignment cannot be verified without source evidence.'
      );
    }

    // Override HuggingFace global instance if the user has provided their own token
    if (profileRow.hf_token) {
      await getHfClient(profileRow.hf_token);
    } else {
      await getHfClient();
    }

    console.log(`🎯 Target identified: ${entry.company}`);

    // Posting age/history gate — print check, ask Yes/No before spending LLM credits
    const postingGate = await gateResumeOnPostingAge({
      url: entry.url,
      company: entry.company,
      title: entry.title || entry.role || '',
      forceYes: argvHasYes(process.argv),
    });
    if (!postingGate.ok) {
      console.error('❌ Tailor aborted: posting check not confirmed (Yes required for old/reposted jobs).');
      process.exitCode = 2;
      return;
    }

    const jdText = await resolveJdText(entry);
    if (!jdText || jdText.length < 100) {
      console.warn(`⚠️ JD text is very short (${jdText?.length || 0} chars). Resume tailoring may be generic. Re-scan or paste JD into pipeline.`);
    }
    const canonicalUrl = canonicalizeUrl(entry.url);
    const result = await tailorPackage(jdText, profile, entry.company, entry.company_type, entry.url);
    if (result?.activeProfile) {
      profile = result.activeProfile;
    }
    let tailoring = stripUnsolicitedAiFromResume(result.resume, jdText);
    result.resume = tailoring;
    if (Array.isArray(profile.experience)) {
      profile.experience = profile.experience.map((role) => {
        const cleaned = stripUnsolicitedAiFromResume(
          { experience: { '0': role.bullets || [] } },
          jdText,
        ).experience?.['0'] || [];
        return { ...role, bullets: cleaned };
      });
    }

    // Debug: Log tailored bullets
    // Debug: Log tailored bullets (handles both flat array and multi-role object)
    const expData = tailoring?.experience;
    if (expData && typeof expData === 'object' && !Array.isArray(expData)) {
      // Multi-role object: {"0": [...], "1": [...], ...}
      const roleKeys = Object.keys(expData);
      const totalBullets = roleKeys.reduce((sum, k) => sum + (Array.isArray(expData[k]) ? expData[k].length : 0), 0);
      debugLog(`[DEBUG] AI generated ${totalBullets} tailored bullets across ${roleKeys.length} roles:`);
      roleKeys.forEach(k => {
        const bullets = expData[k] || [];
        console.log(`  Role ${k}: ${bullets.length} bullets`);
        bullets.forEach((b, i) => console.log(`    ${i + 1}. ${String(b || '').substring(0, 60)}...`));
      });
    } else if (Array.isArray(expData)) {
      // Legacy flat array
      debugLog(`[DEBUG] AI generated ${expData.length} tailored bullets:`);
      expData.forEach((b, i) => console.log(`  ${i + 1}. ${String(b || '').substring(0, 60)}...`));
    } else {
      debugLog(`[DEBUG] No tailored experience bullets returned by AI.`);
    }

    // Calculate ATS Score
    const atsScore = calculateATSScore(profile, jdText, tailoring);
    console.log(
      `📊 ATS Score: ${atsScore.score}/100 (${atsScore.totalMatched}/${atsScore.total} proven JD terms in resume${atsScore.honestOnly ? '; gaps excluded' : ''})`
    );
    if (atsScore.gapKeywords?.length) {
      console.log(`ℹ️  JD gaps not claimed: ${atsScore.gapKeywords.slice(0, 8).join(', ')}`);
    }
    if (atsScore.missing?.length) {
      console.warn(`⚠️  Missing JD keywords in resume: ${atsScore.missing.slice(0, 8).join(', ')}`);
    }
    if (atsScore.totalMatched === 0) {
      console.warn(`\n⚠️  WARNING: 0 JD keywords matched in tailored resume.`);
      console.warn(`   JD may be empty or scrape failed (common on JS-rendered career pages without Playwright).`);
      console.warn(`👉 Run with --deep for Playwright scrape, or ensure jd_text is stored on the job record.\n`);
    }

    // Calculate Years of Experience
    const yearsExp = effectiveYearsOfExperience(profile);
    console.log(`📊 Years of Experience: ${yearsExp}`);

    // Warn if no experience data
    if (!profile.experience || profile.experience.length === 0) {
      console.warn('⚠ No experience data in profile. Resume will be incomplete. Please update your profile via Dashboard Settings.');
    }
    if (!profile.education || profile.education.length === 0) {
      console.warn('⚠ No education data in profile. Resume will be incomplete. Please update your profile via Dashboard Settings.');
    }

    const roleCount = (profile.experience || []).length;
    const maxPages = resolveResumePageBudget(yearsExp, roleCount);
    console.log(`📄 Resume length: up to ${maxPages} page${maxPages > 1 ? 's' : ''} (${roleCount} roles, ${yearsExp}+ years)`);

    // Prepare common replacements
    const c = profile.candidate || {};
    if (!String(c.email || '').trim()) {
      throw new Error(
        'Resume export blocked: candidate email missing. Fill config/profile.yml (or Dashboard profile) before generating a PDF.',
      );
    }
    const contactParts = [c.location, c.email, c.phone].map((x) => String(x || '').trim()).filter(Boolean);
    const linkedinRaw = String(c.linkedin || '').trim().replace(/^https?:\/\//i, '');
    const githubRaw = String(c.github || '').trim().replace(/^https?:\/\//i, '');
    const linkParts = [];
    if (linkedinRaw) {
      linkParts.push(`<a href="https://${linkedinRaw}">${linkedinRaw}</a>`);
    }
    if (githubRaw) {
      linkParts.push(`<a href="https://${githubRaw}">${githubRaw.replace(/^github\.com\//i, '')}</a>`);
    }

    const commonReps = {
      NAME: c.full_name || '',
      EMAIL: c.email || '',
      LOCATION: c.location || '',
      PHONE: c.phone || '',
      CONTACT_BAR: renderContactBarHtml(c),
      CONTACT_LINE: contactParts.join(' · '),
      LINKS_LINE: linkParts.join(' · '),
      LINKEDIN_URL: linkedinRaw ? `https://${linkedinRaw}` : '#',
      LINKEDIN_DISPLAY: linkedinRaw || '',
      PORTFOLIO_URL: githubRaw ? `https://${githubRaw}` : '#',
      PORTFOLIO_DISPLAY: githubRaw || '',
      DATE: '',
      COMPANY_NAME: entry.company,
      JOB_TITLE: entry.title || 'Open role',
      LANG: 'en',
      YEARS_EXP: `${yearsExp}`,
      MAX_PAGES: `${maxPages}`
    };

    // 1. GENERATE RESUME - Show ALL experience entries, just limit bullets per job based on page budget
    const experienceToShow = profile.experience || [];

    // Build portfolio link (conditional) — legacy slot; prefer LINKS_LINE
    const portfolioLink = '';

    // Final catch-all: strip LLM splice artifacts + garbled merges right before render
    if (tailoring?.experience && typeof tailoring.experience === 'object') {
      for (const key of Object.keys(tailoring.experience)) {
        const bullets = tailoring.experience[key];
        if (Array.isArray(bullets)) {
          tailoring.experience[key] = normalizeExperienceBulletList(
            bullets
              .filter((b) => !isEmbeddedJobHeader(b) && !isGarbledBullet(b))
              .map((b) => removeSplicedFragments(b)),
          ).filter((b) => !isIncompleteBullet(b) && !isGarbledBullet(b));
        }
      }
    }
    if (Array.isArray(tailoring?.core_competencies)) {
      tailoring.core_competencies = sanitizeCompetencyList(tailoring.core_competencies, jdText)
        .filter((c) => !isEmployerBrandKeyword(c, jdText));
    }

    const hasExperience = Array.isArray(experienceToShow) && experienceToShow.length > 0;
    const experienceHtml = hasExperience ? renderExperience(experienceToShow, tailoring?.experience, jdText, maxPages) : '';
    const hasExpContent = Boolean(experienceHtml && experienceHtml.trim().length > 0);

    const hasEducation = Array.isArray(profile.education) && profile.education.length > 0;
    const educationHtml = hasEducation ? renderEducation(profile.education) : '';
    const hasEduContent = Boolean(educationHtml && educationHtml.trim().length > 0);

    const alignedProofPoints = selectJdAlignedProofPoints(
      profile.narrative?.proof_points,
      jdText,
      3
    );
    const achievementsHtml = renderAchievements(alignedProofPoints);
    const hasAchievements = Boolean(achievementsHtml && achievementsHtml.trim().length > 0);

    const yearsInline = yearsExp > 0 ? ` • ${yearsExp}+ years` : '';

    const skillsLines = renderCategorizedSkills(
      profile.narrative?.superpowers || [],
      sanitizeCompetencyList(tailoring?.core_competencies || [], jdText),
      jdText,
    );
    const hasSkills = Boolean(skillsLines && String(skillsLines).trim().length > 0);

    const resumeReps = {
      ...commonReps,
      SUMMARY_TEXT: formatResumeSummaryHtml(tailoring?.summary, yearsExp),
      EXPERIENCE: experienceHtml,
      EXPERIENCE_DISPLAY: hasExpContent ? 'block' : 'none',
      ACHIEVEMENTS: achievementsHtml,
      ACHIEVEMENTS_DISPLAY: hasAchievements ? 'block' : 'none',
      EDUCATION: educationHtml,
      EDUCATION_DISPLAY: hasEduContent ? 'block' : 'none',
      SKILLS_LINES: skillsLines,
      SKILLS_DISPLAY: hasSkills ? 'block' : 'none',
      YEARS_EXP_INLINE: yearsInline,
      PORTFOLIO_LINK: portfolioLink
    };

    let resumeHtml = fs.readFileSync(resolveTemplatePath(profile), 'utf8');
    Object.entries(resumeReps).forEach(([key, val]) => {
      resumeHtml = resumeHtml.replace(new RegExp(`{{${key}}}`, 'g'), val || '');
    });

    // ATS 95%+ Guarantee: Verify rendered deliverable against target JD keywords
    const targetAtsKws = (result?.tailoring_plan?.keywords?.atsMirror || []).filter(
      (k) => !isJunkKeyword(k) && !isEditorIdeTool(k)
    );
    if (targetAtsKws.length > 0) {
      const plainTextCv = resumeHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      let renderedAts = measureJdAlignment(
        { summary: plainTextCv, core_competencies: [], experience: {} },
        targetAtsKws
      );
      if (renderedAts.score < 95 && renderedAts.missing?.length) {
        const needed = renderedAts.missing.filter((k) => !isJunkKeyword(k) && !isEditorIdeTool(k));
        if (needed.length > 0) {
          tailoring.core_competencies = [
            ...(tailoring.core_competencies || []),
            ...needed,
          ];
          resumeReps.SKILLS_LINES = renderCategorizedSkills(
            profile.narrative?.superpowers || [],
            sanitizeCompetencyList(tailoring.core_competencies, jdText),
            jdText
          );
          resumeHtml = fs.readFileSync(resolveTemplatePath(profile), 'utf8');
          Object.entries(resumeReps).forEach(([key, val]) => {
            resumeHtml = resumeHtml.replace(new RegExp(`{{${key}}}`, 'g'), val || '');
          });
          const reMeasuredText = resumeHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
          renderedAts = measureJdAlignment(
            { summary: reMeasuredText, core_competencies: [], experience: {} },
            targetAtsKws
          );
        }
      }
      console.log(
        `🎯 Final Rendered Resume ATS Keyword Coverage: ${renderedAts.score}% (${renderedAts.matched.length}/${targetAtsKws.length} target JD keywords)`
      );
    }

    let roleTitle = entry.title || 'Role';
    if (jdText) {
      const titleLine = jdText.split('\n').find((l) => l.toLowerCase().startsWith('job title:'));
      if (titleLine) {
        roleTitle = titleLine.substring(titleLine.indexOf(':') + 1).trim();
      } else if (!entry.title || entry.title === 'Job via URL' || entry.title === 'Role' || entry.title.startsWith('Overview')) {
        // Fallback: extract title from JD text
        const cleanLines = jdText.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
          .filter(l => !/^(skip to|linkedin|jobs|clear text|sign in|join now|apply|save|about the job|overview|responsibilities|qualifications)/i.test(l));
        for (const line of cleanLines.slice(0, 10)) {
          if (line.length >= 4 && line.length <= 100 && /(?:engineer|developer|architect|lead|manager|analyst|specialist|head|director)/i.test(line)) {
            roleTitle = line;
            entry.title = line;
            break;
          }
        }
      }
      // If company is generic or missing, extract from JD text
      if (!entry.company || entry.company === 'Linkedin' || entry.company === 'Custom JD' || entry.company === 'Direct Application' || entry.company === 'Company') {
        const cleanLines = jdText.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
          .filter(l => !/^(skip to|linkedin|jobs|clear text|sign in|join now|apply|save|about the job|overview|get ai)/i.test(l));
        if (cleanLines.length >= 2 && /(?:engineer|developer|architect|lead|manager)/i.test(cleanLines[0])) {
          const comp = cleanLines[1].split(/[·\t]|  /)[0].trim();
          if (comp && comp.length >= 2 && !/^(full-time|remote|contract|part-time)/i.test(comp)) {
            entry.company = comp;
          }
        }
        if (!entry.company || entry.company === 'Linkedin' || entry.company === 'Custom JD') {
          const hiringMatch = jdText.slice(0, 3000).match(/(?:(?:hi|hey|hello)\s+)?([A-Za-z0-9&.\s]{2,35}?)\s+is\s+hiring\s+(?:for\s+)?(?:a\s+|an\s+)?([A-Za-z0-9\s/+\-_]+)/i);
          if (hiringMatch && hiringMatch[1]) {
            entry.company = hiringMatch[1].trim();
          }
        }
      }
    }

    const docPaths = buildApplicationDocumentPaths({
      candidateName: c.full_name || 'Candidate',
      company: entry.company || 'Company',
      roleTitle,
    });
    const resumePathHtml = docPaths.resumeHtml;
    const resumePathPdf = docPaths.resumePdf;
    const clPathHtml = docPaths.coverHtml;
    const clPathPdf = docPaths.coverPdf;

    if (!fs.existsSync('output')) fs.mkdirSync('output');

    // Persist alignment confirmation beside the resume (PASS path)
    if (result.alignment_confirmation) {
      result.alignment_confirmation.meta = {
        ...(result.alignment_confirmation.meta || {}),
        company: entry.company || '',
        role: roleTitle,
        resumePath: resumePathHtml,
      };
      const written = writeAlignmentReport(result.alignment_confirmation, resumePathHtml);
      console.log(`🧾 Alignment report: ${written.mdPath}`);
    }

    fs.writeFileSync(resumePathHtml, resumeHtml);

    // 2. GENERATE COVER LETTER
    const clReps = {
      ...commonReps,
      COVER_SENDER_DETAILS: buildCoverSenderDetails(c),
      COVER_LETTER_TEXT: coverLetterBodyToHtml(result.cover_letter)
    };

    let clHtml = fs.readFileSync('templates/cover-letter.html', 'utf8');
    Object.entries(clReps).forEach(([key, val]) => {
      clHtml = clHtml.replace(new RegExp(`{{${key}}}`, 'g'), val || '');
    });

    fs.writeFileSync(clPathHtml, clHtml);

    console.log(`✅ Package ready: ${resumePathHtml} & ${clPathHtml}`);

    // Persist to Neon DB so it can be viewed on the Vercel dashboard!
    try {
      await sql`
        ALTER TABLE jobs
          ADD COLUMN IF NOT EXISTS resume_html TEXT,
          ADD COLUMN IF NOT EXISTS cover_letter_html TEXT,
          ADD COLUMN IF NOT EXISTS resume_pdf_key TEXT,
          ADD COLUMN IF NOT EXISTS cover_letter_pdf_key TEXT,
          ADD COLUMN IF NOT EXISTS canonical_url TEXT,
          ADD COLUMN IF NOT EXISTS jd_text TEXT,
          ADD COLUMN IF NOT EXISTS ats_content_score INTEGER,
          ADD COLUMN IF NOT EXISTS jd_alignment_score INTEGER;
      `;
      
      // Job title for DB (same as filename role segment)
      const inferredTitle = roleTitle;

      // We assume entry.id exists if it came from DB, else we try to find it by URL or insert it
      if (!entry.id) {
        const [existing] = await sql`
          SELECT id FROM jobs WHERE url = ${entry.url} AND user_id = ${userId} LIMIT 1
        `;
        if (existing) {
          entry.id = existing.id;
          console.log(`📎 Found existing job ID ${entry.id} via URL search.`);
        } else {
          // INSERT a new job!
          const [inserted] = await sql`
            INSERT INTO jobs (user_id, url, canonical_url, company, title, source, score, jd_text, resume_html, cover_letter_html, created_at)
            VALUES (
              ${userId}, 
              ${entry.url}, 
              ${canonicalUrl || entry.url}, 
              ${entry.company || 'Direct Application'}, 
              ${inferredTitle}, 
              'Direct', 
              ${atsScore ? Math.round(atsScore.score / 10) : 5}, 
              ${String(jdText || '').slice(0, 25000)}, 
              ${resumeHtml}, 
              ${clHtml}, 
              NOW()
            )
            RETURNING id
          `;
          if (inserted) {
            entry.id = inserted.id;
            console.log(`🆕 Created new job record in database: id=${entry.id}`);
          }
        }
      }

      if (entry.id) {
        await sql`
          UPDATE jobs
          SET
            resume_html = ${resumeHtml},
            cover_letter_html = ${clHtml},
            canonical_url = COALESCE(${canonicalUrl}, canonical_url),
            jd_text = COALESCE(${String(jdText || '').slice(0, 25000)}, jd_text),
            ats_content_score = ${result.ats_content_score ?? null},
            jd_alignment_score = ${result.jd_alignment_score ?? null}
          WHERE id = ${entry.id} AND user_id = ${userId}
        `;
        console.log(`💾 HTML assets persisted to database for job ID ${entry.id}. You can view/print them from the dashboard!`);
        try {
          const keywords = profile.target_roles?.primary || [];
          await sql`
            INSERT INTO user_profiles (user_id, resume_context, targeting_keywords)
            VALUES (${userId}, ${sql.json(profile)}, ${sql.json(keywords)})
            ON CONFLICT (user_id) 
            DO UPDATE SET 
              resume_context = EXCLUDED.resume_context,
              targeting_keywords = EXCLUDED.targeting_keywords,
              updated_at = NOW()
          `;
          console.log(`🔄 Profile synced to database user_profiles for user ID ${userId}.`);
        } catch (profSyncErr) {
          // non-blocking
        }
      } else {
        console.warn(`⚠ Could not resolve or create job record, skipping HTML persistence.`);
      }
    } catch (dbErr) {
      console.warn(`⚠ Could not save HTML to database: ${dbErr.message}`);
    }

    const generatePdfScript = path.join(process.cwd(), 'generate-pdf.mjs');
    const pdfChromium = await getChromium();
    if (!pdfChromium) {
      console.log("⚠ Playwright unavailable in this runtime. Skipping PDF generation. (View HTML in Dashboard)");
    } else if (fs.existsSync(generatePdfScript)) {
      console.log("📄 Generating PDFs...");
      try {
        execSync(`"${process.execPath}" "${generatePdfScript}" "${resumePathHtml}" "${resumePathPdf}"`);
        execSync(`"${process.execPath}" "${generatePdfScript}" "${clPathHtml}" "${clPathPdf}"`);
        console.log(`✨ SUCCESS! Resume & Cover Letter saved for ${entry.company}`);

        // Upload PDFs to Cloudflare R2 (preferred) and persist keys to DB.
        try {
          const resumePdfBuf = fs.existsSync(resumePathPdf) ? fs.readFileSync(resumePathPdf) : null;
          const clPdfBuf = fs.existsSync(clPathPdf) ? fs.readFileSync(clPathPdf) : null;
          // ALWAYS use job ID for R2 key if available - never fall back to company name
          const keyId = entry?.id || jobId;
          const baseKey = `users/${userId}/jobs/${keyId}/${Date.now()}`;
          console.log(`[R2] Generating key with id=${keyId}, baseKey=${baseKey}`);
          let resumeKey = null;
          let clKey = null;
          let resumeUploaded = false;
          let clUploaded = false;

          if (resumePdfBuf) {
            resumeKey = `${baseKey}-resume.pdf`;
            resumeUploaded = await uploadToR2({ key: resumeKey, body: resumePdfBuf, contentType: 'application/pdf' });
            console.log(resumeUploaded ? `[R2] Resume uploaded: ${resumeKey}` : `[R2] Resume upload FAILED: ${resumeKey}`);
          }
          if (clPdfBuf) {
            clKey = `${baseKey}-cover-letter.pdf`;
            clUploaded = await uploadToR2({ key: clKey, body: clPdfBuf, contentType: 'application/pdf' });
            console.log(clUploaded ? `[R2] Cover letter uploaded: ${clKey}` : `[R2] Cover letter upload FAILED: ${clKey}`);
          }

          // Only save keys to DB if upload was successful
          if (resumeUploaded || clUploaded) {
            if (entry.id) {
              await sql`
                UPDATE jobs
                SET
                  resume_pdf_key = COALESCE(${resumeUploaded ? resumeKey : null}, resume_pdf_key),
                  cover_letter_pdf_key = COALESCE(${clUploaded ? clKey : null}, cover_letter_pdf_key)
                WHERE id = ${entry.id} AND user_id = ${userId}
              `;
              console.log('💾 PDFs uploaded to R2 and keys persisted to database.');
            } else {
              console.warn('⚠ Skipping PDF key persistence as job ID is missing.');
            }
          } else {
            console.warn('⚠ No PDFs were uploaded to R2 (check credentials/bucket).');
          }
        } catch (pdfDbErr) {
          console.warn(`⚠ Could not upload PDFs to R2: ${pdfDbErr.message}`);
        }
      } catch (pdfErr) {
        console.warn(`⚠ PDF generation unavailable in this runtime (${pdfErr.message}).`);
      }
    } else {
      console.log("⚠ generate-pdf.mjs unavailable in this runtime.");
    }

  } catch (err) {
    console.error("❌ Agentic Tailor Failed:", err.message || err);
    if (err?.alignmentResult) {
      try {
        if (!fs.existsSync('output')) fs.mkdirSync('output');
        const failBase = path.join(
          'output',
          `alignment-failed-${Date.now()}`
        );
        const written = writeAlignmentReport(err.alignmentResult, failBase);
        console.error(`🧾 Alignment FAIL report: ${written.mdPath}`);
      } catch (reportErr) {
        console.error(`⚠ Could not write alignment fail report: ${reportErr.message}`);
      }
    }
    process.exitCode = 1;
  }
})();
