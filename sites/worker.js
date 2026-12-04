const SECURITY_HEADERS = {
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
}

const METRICS_JSON_PATHS = new Set(['/metrics.json', '/metrics-summary.json', '/commit-log.json'])
const METRICS_PUBLISH_PREFIX = '/api/metrics/'
const SUMMARY_R2_PREFIX = 'ai-summaries/v2/'
const ACTIVE_RUN_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested'])
const DEFAULT_REPO = 'beto-ov/repo-metrics'
const DEFAULT_WORKFLOW = 'refresh-cloudflare.yml'
const DEFAULT_REF = 'main'
const DEFAULT_COOLDOWN_SECONDS = 120

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_OPENAI_MODEL = 'gpt-6.1-terra'
const DEFAULT_WORKERS_AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
const MAX_SUMMARY_RANGE_DAYS = 366
const MAX_PROMPT_ITEMS = 240
const SUMMARY_CACHE_TTL_SECONDS = 3600
const VALID_TOPIC_CATEGORIES = new Set(['feature', 'fix', 'infrastructure', 'quality', 'ops'])
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const LEDGER_SUBJECT_RE = /^(?:chore\(ledger\)|ledger)\s*:/i

function withHeaders(response, pathname) {
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value)
  if (METRICS_JSON_PATHS.has(pathname)) headers.set('Cache-Control', 'no-cache')
  else if (pathname.startsWith('/assets/')) headers.set('Cache-Control', 'public, max-age=31536000, immutable')
  else headers.set('Cache-Control', 'no-cache')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...extraHeaders,
  })
  return new Response(JSON.stringify(body), { status, headers })
}

function getRefreshConfig(env) {
  const token = String(env?.GITHUB_REFRESH_TOKEN ?? '').trim()
  const repo = String(env?.GITHUB_REFRESH_REPO ?? DEFAULT_REPO).trim() || DEFAULT_REPO
  const workflow = String(env?.GITHUB_REFRESH_WORKFLOW ?? DEFAULT_WORKFLOW).trim() || DEFAULT_WORKFLOW
  const ref = String(env?.GITHUB_REFRESH_REF ?? DEFAULT_REF).trim() || DEFAULT_REF
  const parsedCooldown = Number.parseInt(String(env?.REFRESH_COOLDOWN_SECONDS ?? DEFAULT_COOLDOWN_SECONDS), 10)
  const cooldownSeconds = Number.isFinite(parsedCooldown) && parsedCooldown >= 0 ? parsedCooldown : DEFAULT_COOLDOWN_SECONDS
  return { token, repo, workflow, ref, cooldownSeconds }
}

function getSummaryConfig(env) {
  const openaiApiKey = String(env?.OPENAI_API_KEY ?? '').trim()
  const openaiBaseUrl = (String(env?.OPENAI_BASE_URL ?? DEFAULT_OPENAI_BASE_URL).trim() || DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, '')
  const openaiModel = String(env?.OPENAI_SUMMARY_MODEL ?? DEFAULT_OPENAI_MODEL).trim() || DEFAULT_OPENAI_MODEL
  const workersAiModel = String(env?.WORKERS_AI_SUMMARY_MODEL ?? DEFAULT_WORKERS_AI_MODEL).trim() || DEFAULT_WORKERS_AI_MODEL
  const hasWorkersAi = Boolean(env?.AI && typeof env.AI.run === 'function')
  const provider = openaiApiKey ? 'openai' : hasWorkersAi ? 'workers_ai' : null
  const model = provider === 'openai' ? openaiModel : provider === 'workers_ai' ? workersAiModel : null
  return {
    configured: provider !== null,
    provider,
    model,
    openaiApiKey,
    openaiBaseUrl,
    openaiModel,
    workersAiModel,
    hasWorkersAi,
  }
}

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'onevisa-engineering-pulse',
  }
}

function summarizeRun(run) {
  if (!run) return null
  return {
    id: run.id,
    status: run.status,
    conclusion: run.conclusion ?? null,
    created_at: run.created_at,
    updated_at: run.updated_at,
    html_url: run.html_url,
  }
}

async function fetchLatestRun(config, fetchImpl = fetch) {
  const url = `https://api.github.com/repos/${config.repo}/actions/workflows/${encodeURIComponent(config.workflow)}/runs?per_page=1`
  const response = await fetchImpl(url, { headers: githubHeaders(config.token) })
  if (!response.ok) {
    return { error: `GitHub status check failed (HTTP ${response.status})`, status: response.status, run: null }
  }
  const payload = await response.json()
  const latest = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs[0] ?? null : null
  return { error: null, status: 200, run: latest }
}

function isSameOriginRequest(request, url) {
  const origin = request.headers.get('Origin')
  if (origin) return origin === url.origin
  const referer = request.headers.get('Referer')
  if (referer) {
    try {
      return new URL(referer).origin === url.origin
    } catch {
      return false
    }
  }
  return true
}

function parseIsoDayUtc(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  const ms = Date.UTC(year, month - 1, day)
  const date = new Date(ms)
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
  ) {
    return null
  }
  return ms
}

function cleanStringArray(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const result = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

function isLedgerBookkeeping(commit) {
  return commit?.repo === 'ov-control-center' && LEDGER_SUBJECT_RE.test(String(commit?.subject ?? ''))
}

function normalizeSubjectKey(subject) {
  return String(subject ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
}

function commitEngineeringLines(commit) {
  const eng = commit?.impact?.engineering?.changed_lines
  return typeof eng === 'number' && Number.isFinite(eng) ? eng : Number(commit?.changed_lines ?? 0)
}

// Mirrors dashboard/src/utils/contributions.ts: 1 point per commit + sqrt(engineering changed lines).
function commitContributionPoints(commit) {
  return 1 + Math.sqrt(Math.max(0, commitEngineeringLines(commit)))
}

function roundPoints(value) {
  return Math.round(Math.max(0, Number(value) || 0) * 10) / 10
}

function commitPriorityScore(item) {
  const typeWeight = item.type === 'feature'
    ? 40
    : item.type === 'fix'
      ? 32
      : item.type === 'refactor'
        ? 22
        : item.type === 'docs' || item.type === 'test'
          ? 12
          : 6
  const sizeWeight = Math.min(35, Math.sqrt(Math.max(0, item.changed_lines)))
  const repoCountWeight = Math.min(10, item.commits.length * 2)
  return typeWeight + sizeWeight + repoCountWeight
}

export function prepareCommitsForSummary(commitLog, summaryMeta, options) {
  const { from, to, people = [], repos = [], includeAutomation = false } = options
  const peopleFilter = new Set(people)
  const repoFilter = new Set(repos)
  const metaPeople = Array.isArray(summaryMeta?.people) ? summaryMeta.people : []
  const automationIds = new Set(metaPeople.filter(p => p.kind === 'automation').map(p => p.id))
  const personNameById = new Map(metaPeople.map(p => [p.id, p.name || p.id]))
  const reposMeta = summaryMeta?.repos && typeof summaryMeta.repos === 'object' ? summaryMeta.repos : {}

  const matched = []
  for (const commit of commitLog) {
    if (!commit || typeof commit.date !== 'string') continue
    if (commit.date < from || commit.date > to) continue
    if (repoFilter.size > 0 && !repoFilter.has(commit.repo)) continue
    if (peopleFilter.size > 0) {
      if (!peopleFilter.has(commit.person)) continue
    } else if (!includeAutomation && automationIds.has(commit.person)) {
      continue
    }
    matched.push(commit)
  }

  const byPersonRaw = new Map()
  for (const commit of matched) {
    const list = byPersonRaw.get(commit.person) ?? []
    list.push(commit)
    byPersonRaw.set(commit.person, list)
  }

  const peopleStats = []
  const compactedByPerson = new Map()
  let filteredNoiseCount = 0
  let totalPointsRaw = 0
  let signalPointsRaw = 0

  for (const [personId, personCommits] of byPersonRaw.entries()) {
    const primary = personCommits.filter(c => !c.merge && !isLedgerBookkeeping(c))
    const chosen = primary.length > 0 ? primary : personCommits
    filteredNoiseCount += personCommits.length - chosen.length

    const personTotalPoints = personCommits.reduce((sum, c) => sum + commitContributionPoints(c), 0)
    const personSignalPoints = chosen.reduce((sum, c) => sum + commitContributionPoints(c), 0)
    totalPointsRaw += personTotalPoints
    signalPointsRaw += personSignalPoints

    const repoSet = new Set(personCommits.map(c => c.repo))
    peopleStats.push({
      id: personId,
      name: personNameById.get(personId) ?? personId,
      total_commits: personCommits.length,
      signal_commits: chosen.length,
      total_points: roundPoints(personTotalPoints),
      signal_points: roundPoints(personSignalPoints),
      repos: [...repoSet],
    })

    // Deduplicate identical (repo, subject) pairs (e.g. cherry-picks / synced branches)
    // while retaining all underlying commits so drilldown links stay complete.
    const dedup = new Map()
    for (const commit of chosen) {
      const key = `${commit.repo}::${normalizeSubjectKey(commit.subject)}`
      const existing = dedup.get(key)
      const engLines = commitEngineeringLines(commit)
      const pts = commitContributionPoints(commit)
      if (existing) {
        existing.commits.push(commit)
        existing.changed_lines += engLines
        existing.points += pts
        if (commit.date > existing.latest_date) existing.latest_date = commit.date
        if (commit.date < existing.earliest_date) existing.earliest_date = commit.date
      } else {
        dedup.set(key, {
          person: personId,
          repo: commit.repo,
          subject: String(commit.subject ?? '').trim().slice(0, 180),
          type: commit.type || 'other',
          earliest_date: commit.date,
          latest_date: commit.date,
          changed_lines: engLines,
          points: pts,
          commits: [commit],
        })
      }
    }

    const items = [...dedup.values()].sort((a, b) => {
      if (b.latest_date !== a.latest_date) return b.latest_date.localeCompare(a.latest_date)
      return b.points - a.points
    })
    compactedByPerson.set(personId, items)
  }

  peopleStats.sort((a, b) => b.total_points - a.total_points || b.total_commits - a.total_commits)

  const totalUniqueItems = [...compactedByPerson.values()].reduce((sum, items) => sum + items.length, 0)
  const selectedItems = []

  if (totalUniqueItems <= MAX_PROMPT_ITEMS) {
    for (const stat of peopleStats) {
      selectedItems.push(...(compactedByPerson.get(stat.id) ?? []))
    }
  } else {
    // Allocate a fair floor per person so smaller contributors are never crowded out.
    const personCount = Math.max(1, peopleStats.length)
    const floorPerPerson = Math.max(8, Math.floor((MAX_PROMPT_ITEMS * 0.45) / personCount))
    const quotas = new Map()
    let remaining = MAX_PROMPT_ITEMS

    for (const stat of peopleStats) {
      const available = (compactedByPerson.get(stat.id) ?? []).length
      const take = Math.min(available, floorPerPerson)
      quotas.set(stat.id, take)
      remaining -= take
    }

    if (remaining > 0) {
      const expandable = peopleStats
        .map(stat => ({
          id: stat.id,
          surplus: Math.max(0, (compactedByPerson.get(stat.id) ?? []).length - (quotas.get(stat.id) ?? 0)),
        }))
        .filter(entry => entry.surplus > 0)
      const totalSurplus = expandable.reduce((sum, entry) => sum + entry.surplus, 0)
      if (totalSurplus > 0) {
        for (const entry of expandable) {
          const share = Math.min(entry.surplus, Math.floor((entry.surplus / totalSurplus) * remaining))
          quotas.set(entry.id, (quotas.get(entry.id) ?? 0) + share)
          remaining -= share
        }
        for (const entry of expandable) {
          if (remaining <= 0) break
          const current = quotas.get(entry.id) ?? 0
          const available = (compactedByPerson.get(entry.id) ?? []).length
          if (current < available) {
            quotas.set(entry.id, current + 1)
            remaining -= 1
          }
        }
      }
    }

    for (const stat of peopleStats) {
      const items = compactedByPerson.get(stat.id) ?? []
      const limit = quotas.get(stat.id) ?? items.length
      if (items.length <= limit) {
        selectedItems.push(...items)
      } else {
        const picked = [...items]
          .sort((a, b) => commitPriorityScore(b) - commitPriorityScore(a))
          .slice(0, limit)
          .sort((a, b) => b.latest_date.localeCompare(a.latest_date))
        selectedItems.push(...picked)
      }
    }
  }

  const idToItem = new Map()
  const indexedItems = selectedItems.map((item, idx) => {
    const id = `c${idx + 1}`
    const indexed = { id, ...item }
    idToItem.set(id, indexed)
    return indexed
  })

  const repoDisplayNames = {}
  for (const commit of matched) {
    if (!repoDisplayNames[commit.repo]) {
      repoDisplayNames[commit.repo] = reposMeta[commit.repo]?.display_name || commit.repo
    }
  }

  return {
    totalCommits: matched.length,
    totalPoints: roundPoints(totalPointsRaw),
    signalPoints: roundPoints(signalPointsRaw),
    filteredNoiseCount,
    uniqueItemCount: totalUniqueItems,
    promptItemCount: indexedItems.length,
    truncated: totalUniqueItems > indexedItems.length,
    peopleStats,
    repoDisplayNames,
    indexedItems,
    idToItem,
  }
}

function buildSummaryMessages(prepared, { from, to }) {
  const systemPrompt = [
    'You are an engineering lead writing an ultra-concise executive digest of Git commits for OneVisa.',
    'Synthesize the commits into HIGH-LEVEL topics/initiatives so a leader can scan what the team and each member worked on in 15 seconds, then expand any topic one level down.',
    '',
    'Strict rules:',
    '1. Keep topics VERY high-level and concise. Merge related commits across repos/PRs (including shared ticket IDs like OV-XXXX or shared features) into one cohesive topic.',
    '2. Aim for 3 to 9 topics total across the timeframe (typically 2 to 5 topics per active member). NEVER create one topic per commit.',
    '3. Every active member in the input MUST appear in at least one topic they worked on.',
    '4. Topic titles must be 3 to 6 words in crisp product/engineering language (never raw commit prefixes like "feat(foo):").',
    '5. Topic summaries must be 1 short sentence (max 20 words).',
    '6. For each topic, include `contributors`: every person who contributed to that topic with a short 5–12 word `role` describing their specific part.',
    '7. For each topic, include `details` (the "one level down" breakdown): 1 to 5 concise deliverables (6–15 words each), each attributed to one `person` ID, the relevant `repos`, and the exact `commit_ids` (e.g. ["c1","c4"]) supporting it. Map every relevant commit_id to its matching detail and avoid assigning the same commit_id to multiple topics so contribution-point effort shares stay accurate.',
    '8. Only use `person` IDs, `repo` IDs, and `commit_ids` present in the input. Never invent IDs, tickets, or facts.',
    '9. `category` must be one of: "feature", "fix", "infrastructure", "quality", "ops".',
    '10. Respond ONLY with a single valid JSON object matching this exact structure:',
    '{"headline":"string","topics":[{"id":"topic-1","title":"string","summary":"string","category":"feature","contributors":[{"person":"id","role":"string"}],"details":[{"label":"string","person":"id","repos":["repo-id"],"commit_ids":["c1"]}]}]}',
  ].join('\n')

  const itemsByPerson = new Map()
  for (const item of prepared.indexedItems) {
    const list = itemsByPerson.get(item.person) ?? []
    list.push(item)
    itemsByPerson.set(item.person, list)
  }

  const lines = [
    `Timeframe: ${from} to ${to}`,
    `Active members: ${prepared.peopleStats.map(p => `${p.id} (${p.name})`).join(', ')}`,
    `Repositories: ${Object.entries(prepared.repoDisplayNames).map(([id, name]) => `${id}=${name}`).join(', ')}`,
    '',
    'Commits grouped by member:',
  ]

  for (const stat of prepared.peopleStats) {
    const items = itemsByPerson.get(stat.id) ?? []
    if (items.length === 0) continue
    lines.push('')
    lines.push(`## ${stat.id} (${stat.name}) — ${stat.total_commits} commits, ${Math.round(stat.total_points)} pts`)
    for (const item of items) {
      const repeats = item.commits.length > 1 ? ` x${item.commits.length}` : ''
      const ptStr = ` ${Math.max(1, Math.round(item.points))}pt`
      const lineStr = item.changed_lines > 0 ? ` ~${item.changed_lines}L` : ''
      lines.push(`${item.id} | ${item.latest_date} | ${item.repo} | ${item.type}${ptStr}${lineStr}${repeats} | ${item.subject}`)
    }
  }

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: lines.join('\n') },
  ]
}

export function extractJsonObject(rawText) {
  if (typeof rawText !== 'string') return null
  const trimmed = rawText.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    // Strip markdown code fences if present
    const fenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
    try {
      return JSON.parse(fenced)
    } catch {
      const start = fenced.indexOf('{')
      const end = fenced.lastIndexOf('}')
      if (start !== -1 && end > start) {
        try {
          return JSON.parse(fenced.slice(start, end + 1))
        } catch {
          return null
        }
      }
      return null
    }
  }
}

function serializeCommitForClient(commit) {
  return {
    sha: commit.sha,
    date: commit.date,
    timestamp: commit.timestamp,
    repo: commit.repo,
    person: commit.person,
    subject: commit.subject,
    type: commit.type,
    lines_added: commit.lines_added ?? 0,
    updated_lines: commit.updated_lines ?? 0,
    lines_deleted: commit.lines_deleted ?? 0,
    changed_lines: commitEngineeringLines(commit),
    points: roundPoints(commitContributionPoints(commit)),
  }
}

export function normalizeSummaryOutput(parsed, prepared) {
  const validPeople = new Set(prepared.peopleStats.map(p => p.id))
  const validRepos = new Set(Object.keys(prepared.repoDisplayNames))
  const rawTopics = Array.isArray(parsed?.topics) ? parsed.topics : []
  const topics = []

  for (let i = 0; i < rawTopics.length; i++) {
    const raw = rawTopics[i]
    if (!raw || typeof raw !== 'object') continue
    const title = String(raw.title ?? '').trim()
    if (!title) continue
    const summary = String(raw.summary ?? '').trim()
    const rawCategory = String(raw.category ?? '').trim().toLowerCase()
    const category = VALID_TOPIC_CATEGORIES.has(rawCategory) ? rawCategory : 'feature'

    const topicCommitBySha = new Map()
    const topicRepos = new Set()
    const topicPeopleFromCommits = new Set()

    const rawDetails = Array.isArray(raw.details) ? raw.details : []
    const details = []

    for (let j = 0; j < rawDetails.length; j++) {
      const det = rawDetails[j]
      if (!det || typeof det !== 'object') continue
      const label = String(det.label ?? '').trim()
      if (!label) continue

      const detailCommitsBySha = new Map()
      const rawIds = Array.isArray(det.commit_ids) ? det.commit_ids : []
      for (const rawId of rawIds) {
        const key = String(rawId ?? '').trim()
        const matchedItem = prepared.idToItem.get(key)
        if (!matchedItem) continue
        for (const commit of matchedItem.commits) {
          if (!detailCommitsBySha.has(commit.sha)) detailCommitsBySha.set(commit.sha, commit)
          if (!topicCommitBySha.has(commit.sha)) topicCommitBySha.set(commit.sha, commit)
          topicRepos.add(commit.repo)
          topicPeopleFromCommits.add(commit.person)
        }
      }

      const detailCommits = [...detailCommitsBySha.values()]
        .sort((a, b) => String(b.timestamp || b.date).localeCompare(String(a.timestamp || a.date)))

      const rawPerson = String(det.person ?? '').trim()
      const person = validPeople.has(rawPerson)
        ? rawPerson
        : detailCommits[0]?.person ?? null

      const detailRepoSet = new Set(detailCommits.map(c => c.repo))
      if (detailRepoSet.size === 0 && Array.isArray(det.repos)) {
        for (const repoId of det.repos) {
          const cleanRepo = String(repoId ?? '').trim()
          if (validRepos.has(cleanRepo)) {
            detailRepoSet.add(cleanRepo)
            topicRepos.add(cleanRepo)
          }
        }
      }

      if (person) topicPeopleFromCommits.add(person)

      const detailPoints = detailCommits.reduce((sum, c) => sum + commitContributionPoints(c), 0)

      details.push({
        id: `topic-${i + 1}-detail-${j + 1}`,
        label,
        person,
        repos: [...detailRepoSet],
        commit_count: detailCommits.length,
        points: roundPoints(detailPoints),
        commits: detailCommits.map(serializeCommitForClient),
      })
    }

    details.sort((a, b) => b.points - a.points || b.commit_count - a.commit_count)

    const contributorRoleById = new Map()
    const rawContributors = Array.isArray(raw.contributors) ? raw.contributors : []
    for (const entry of rawContributors) {
      if (!entry || typeof entry !== 'object') continue
      const personId = String(entry.person ?? '').trim()
      if (!validPeople.has(personId)) continue
      const role = String(entry.role ?? '').trim()
      if (!contributorRoleById.has(personId)) contributorRoleById.set(personId, role)
    }

    for (const personId of topicPeopleFromCommits) {
      if (validPeople.has(personId) && !contributorRoleById.has(personId)) {
        contributorRoleById.set(personId, '')
      }
    }

    const topicCommits = [...topicCommitBySha.values()]
      .sort((a, b) => String(b.timestamp || b.date).localeCompare(String(a.timestamp || a.date)))

    const commitCountByPerson = new Map()
    const pointsByPerson = new Map()
    const reposByPerson = new Map()
    for (const commit of topicCommits) {
      commitCountByPerson.set(commit.person, (commitCountByPerson.get(commit.person) ?? 0) + 1)
      pointsByPerson.set(commit.person, (pointsByPerson.get(commit.person) ?? 0) + commitContributionPoints(commit))
      const set = reposByPerson.get(commit.person) ?? new Set()
      set.add(commit.repo)
      reposByPerson.set(commit.person, set)
    }

    const contributors = [...contributorRoleById.entries()]
      .map(([person, role]) => ({
        person,
        role: role || summary,
        commit_count: commitCountByPerson.get(person) ?? 0,
        points: roundPoints(pointsByPerson.get(person) ?? 0),
        repos: [...(reposByPerson.get(person) ?? [])],
      }))
      .sort((a, b) => b.points - a.points || b.commit_count - a.commit_count)

    if (contributors.length === 0) continue

    const changedLines = topicCommits.reduce((sum, c) => sum + commitEngineeringLines(c), 0)
    const topicPoints = topicCommits.reduce((sum, c) => sum + commitContributionPoints(c), 0)

    topics.push({
      id: `topic-${i + 1}`,
      title,
      summary,
      category,
      contributors,
      repos: [...topicRepos],
      commit_count: topicCommits.length,
      changed_lines: changedLines,
      points: roundPoints(topicPoints),
      details,
      commits: topicCommits.map(serializeCommitForClient),
    })
  }

  topics.sort((a, b) => b.points - a.points || b.commit_count - a.commit_count || b.changed_lines - a.changed_lines)

  const headline = String(parsed?.headline ?? '').trim()
    || (topics.length > 0
      ? `Covered ${topics.length} high-level engineering ${topics.length === 1 ? 'topic' : 'topics'} across ${prepared.peopleStats.length} ${prepared.peopleStats.length === 1 ? 'member' : 'members'}.`
      : 'No high-level topics could be synthesized for this timeframe.')

  return { headline, topics }
}

async function callOpenAI(config, messages, fetchImpl = fetch) {
  const isModernReasoningModel = /^(?:gpt-6|gpt-5|o1|o3|o4)/i.test(config.openaiModel)
  const payload = {
    model: config.openaiModel,
    messages,
    response_format: { type: 'json_object' },
  }
  if (isModernReasoningModel) {
    payload.max_completion_tokens = 5000
    payload.reasoning_effort = 'low'
  } else {
    payload.temperature = 0.2
    payload.max_tokens = 2600
  }

  const response = await fetchImpl(`${config.openaiBaseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.openaiApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    let message = `OpenAI request failed (HTTP ${response.status})`
    try {
      const errBody = await response.json()
      if (errBody?.error?.message) message = `OpenAI error: ${errBody.error.message}`
    } catch {
      // ignore body parse failures
    }
    const err = new Error(message)
    err.status = response.status
    throw err
  }

  const data = await response.json()
  const content = data?.choices?.[0]?.message?.content
  const parsed = extractJsonObject(typeof content === 'string' ? content : '')
  if (!parsed) {
    throw new Error('OpenAI returned malformed JSON summary output.')
  }
  return { parsed, provider: 'openai', model: config.openaiModel }
}

async function callWorkersAI(config, env, messages) {
  const result = await env.AI.run(config.workersAiModel, {
    messages,
    temperature: 0.2,
    max_tokens: 2600,
  })
  const rawContent = typeof result === 'string'
    ? result
    : typeof result?.response === 'string'
      ? result.response
      : typeof result?.choices?.[0]?.message?.content === 'string'
        ? result.choices[0].message.content
        : result?.response && typeof result.response === 'object'
          ? JSON.stringify(result.response)
          : ''

  const parsed = extractJsonObject(rawContent)
  if (!parsed) {
    throw new Error('Workers AI returned malformed JSON summary output.')
  }
  return { parsed, provider: 'workers_ai', model: config.workersAiModel }
}

async function generateWithFallback(config, env, messages, fetchImpl = fetch) {
  if (config.openaiApiKey) {
    try {
      const result = await callOpenAI(config, messages, fetchImpl)
      return { ...result, fallback_used: false }
    } catch (openaiError) {
      if (config.hasWorkersAi) {
        const fallback = await callWorkersAI(config, env, messages)
        return { ...fallback, fallback_used: true }
      }
      throw openaiError
    }
  }
  if (config.hasWorkersAi) {
    const result = await callWorkersAI(config, env, messages)
    return { ...result, fallback_used: false }
  }
  throw new Error('No AI provider is configured.')
}

function hasR2Bucket(env) {
  return Boolean(env?.METRICS_BUCKET && typeof env.METRICS_BUCKET.get === 'function')
}

async function readR2Json(object) {
  if (!object) return null
  if (typeof object.json === 'function') return object.json()
  if (typeof object.text === 'function') return JSON.parse(await object.text())
  return new Response(object.body).json()
}

function normalizeEtag(value) {
  return String(value ?? '').trim().replace(/^W\//i, '')
}

function etagMatches(ifNoneMatchHeader, currentEtag) {
  if (!ifNoneMatchHeader || !currentEtag) return false
  const target = normalizeEtag(currentEtag)
  for (const rawPart of String(ifNoneMatchHeader).split(',')) {
    const token = rawPart.trim()
    if (token === '*') return true
    if (normalizeEtag(token) === target) return true
  }
  return false
}

async function serveMetricsFromR2(request, pathname, env) {
  if (!hasR2Bucket(env)) return null
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  const key = pathname.slice(1)
  const ifNoneMatch = request.headers.get('If-None-Match')

  try {
    if (request.method === 'HEAD' || (ifNoneMatch && typeof env.METRICS_BUCKET.head === 'function')) {
      const headObj = typeof env.METRICS_BUCKET.head === 'function'
        ? await env.METRICS_BUCKET.head(key)
        : await env.METRICS_BUCKET.get(key)
      if (!headObj) return null
      const headers = new Headers({
        'Content-Type': headObj.httpMetadata?.contentType || 'application/json; charset=utf-8',
        'Cache-Control': 'no-cache',
        'X-Data-Source': 'r2',
        ...SECURITY_HEADERS,
      })
      if (headObj.httpEtag) headers.set('ETag', headObj.httpEtag)
      if (typeof headObj.size === 'number') headers.set('Content-Length', String(headObj.size))
      if (headObj.httpEtag && etagMatches(ifNoneMatch, headObj.httpEtag)) {
        headers.delete('Content-Length')
        return new Response(null, { status: 304, headers })
      }
      if (request.method === 'HEAD') {
        return new Response(null, { status: 200, headers })
      }
    }

    const obj = await env.METRICS_BUCKET.get(key)
    if (!obj) return null
    const headers = new Headers({
      'Content-Type': obj.httpMetadata?.contentType || 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Data-Source': 'r2',
      ...SECURITY_HEADERS,
    })
    if (obj.httpEtag) headers.set('ETag', obj.httpEtag)
    if (typeof obj.size === 'number') headers.set('Content-Length', String(obj.size))
    if (obj.httpEtag && etagMatches(ifNoneMatch, obj.httpEtag)) {
      if (obj.body && typeof obj.body.cancel === 'function') {
        try {
          await obj.body.cancel()
        } catch {
          // ignore stream cancel errors
        }
      }
      headers.delete('Content-Length')
      return new Response(null, { status: 304, headers })
    }
    return new Response(obj.body, { status: 200, headers })
  } catch {
    return null
  }
}

async function loadStaticAssetsForSummary(request, env) {
  if (hasR2Bucket(env)) {
    try {
      const [summaryObj, commitsObj] = await Promise.all([
        env.METRICS_BUCKET.get('metrics-summary.json'),
        env.METRICS_BUCKET.get('commit-log.json'),
      ])
      if (summaryObj && commitsObj) {
        const [summaryMeta, commitLog] = await Promise.all([
          readR2Json(summaryObj),
          readR2Json(commitsObj),
        ])
        return { summaryMeta, commitLog: Array.isArray(commitLog) ? commitLog : [] }
      }
      const fullObj = await env.METRICS_BUCKET.get('metrics.json')
      if (fullObj) {
        const full = await readR2Json(fullObj)
        return { summaryMeta: full, commitLog: Array.isArray(full?.commit_log) ? full.commit_log : [] }
      }
    } catch {
      // Fall back to static ASSETS bundle when R2 is temporarily unavailable.
    }
  }

  const [summaryResp, commitsResp] = await Promise.all([
    env.ASSETS.fetch(new Request(new URL('/metrics-summary.json', request.url))),
    env.ASSETS.fetch(new Request(new URL('/commit-log.json', request.url))),
  ])

  if (summaryResp.ok && commitsResp.ok) {
    const [summaryMeta, commitLog] = await Promise.all([summaryResp.json(), commitsResp.json()])
    return { summaryMeta, commitLog: Array.isArray(commitLog) ? commitLog : [] }
  }

  const fullResp = await env.ASSETS.fetch(new Request(new URL('/metrics.json', request.url)))
  if (!fullResp.ok) {
    throw new Error(`Could not load commit history assets (HTTP ${fullResp.status}).`)
  }
  const full = await fullResp.json()
  return { summaryMeta: full, commitLog: Array.isArray(full?.commit_log) ? full.commit_log : [] }
}

function buildSummaryCacheKey(url, generatedAt, { from, to, people, repos, includeAutomation }) {
  const cacheUrl = new URL('/__cache/ai-summary', url.origin)
  cacheUrl.searchParams.set('v', '2')
  cacheUrl.searchParams.set('gen', String(generatedAt || ''))
  cacheUrl.searchParams.set('from', from)
  cacheUrl.searchParams.set('to', to)
  cacheUrl.searchParams.set('people', [...people].sort().join(','))
  cacheUrl.searchParams.set('repos', [...repos].sort().join(','))
  cacheUrl.searchParams.set('bots', includeAutomation ? '1' : '0')
  return new Request(cacheUrl.toString(), { method: 'GET' })
}

async function buildSummaryR2Key(generatedAt, { from, to, people, repos, includeAutomation }) {
  const canonical = [
    'v2',
    String(generatedAt || ''),
    from,
    to,
    [...people].sort().join(','),
    [...repos].sort().join(','),
    includeAutomation ? '1' : '0',
  ].join('|')
  const bytes = new TextEncoder().encode(canonical)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hex = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
  return `${SUMMARY_R2_PREFIX}${hex}.json`
}

async function writeEdgeSummaryCache(cache, cacheKey, payload) {
  if (!cache || !cacheKey) return
  try {
    await cache.put(
      cacheKey,
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `public, max-age=${SUMMARY_CACHE_TTL_SECONDS}`,
        },
      }),
    )
  } catch {
    // ignore cache write failures
  }
}

function getDefaultCache() {
  try {
    if (typeof caches !== 'undefined' && caches?.default) return caches.default
  } catch {
    // ignore outside Workers runtime
  }
  return null
}

async function handleAISummaryStatus(request, env) {
  if (request.method !== 'GET') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, { Allow: 'GET' })
  }
  const config = getSummaryConfig(env)
  return jsonResponse({
    configured: config.configured,
    provider: config.provider,
    model: config.model,
    has_fallback: Boolean(config.openaiApiKey && config.hasWorkersAi),
  })
}

async function handleAISummary(request, url, env, fetchImpl = fetch) {
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, { Allow: 'POST' })
  }
  if (!isSameOriginRequest(request, url)) {
    return jsonResponse({ ok: false, error: 'Cross-origin AI summary requests are not allowed.' }, 403)
  }

  let body
  try {
    body = await request.json()
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400)
  }

  const cacheOnly = Boolean(body?.cacheOnly)
  const config = getSummaryConfig(env)
  if (!cacheOnly && !config.configured) {
    return jsonResponse({
      ok: false,
      configured: false,
      error: 'AI summaries are not configured on this worker. Set OPENAI_API_KEY via wrangler secret or bind Cloudflare Workers AI.',
    }, 503)
  }

  const from = String(body?.from ?? '').trim()
  const to = String(body?.to ?? '').trim()
  const fromMs = parseIsoDayUtc(from)
  const toMs = parseIsoDayUtc(to)
  if (fromMs === null || toMs === null) {
    return jsonResponse({ ok: false, error: 'Both "from" and "to" must be valid YYYY-MM-DD dates.' }, 400)
  }
  if (fromMs > toMs) {
    return jsonResponse({ ok: false, error: '"from" date must be on or before "to" date.' }, 400)
  }
  const spanDays = Math.round((toMs - fromMs) / 86_400_000) + 1
  if (spanDays > MAX_SUMMARY_RANGE_DAYS) {
    return jsonResponse({ ok: false, error: `Timeframe cannot exceed ${MAX_SUMMARY_RANGE_DAYS} days.` }, 400)
  }

  const people = cleanStringArray(body?.people)
  const repos = cleanStringArray(body?.repos)
  const includeAutomation = Boolean(body?.includeAutomation)
  const force = Boolean(body?.force)

  let assets
  try {
    assets = await loadStaticAssetsForSummary(request, env)
  } catch (err) {
    return jsonResponse({ ok: false, error: err instanceof Error ? err.message : 'Failed to load commit history.' }, 502)
  }

  const scopeForCache = { from, to, people, repos, includeAutomation }
  const cache = getDefaultCache()
  const cacheKey = cache
    ? buildSummaryCacheKey(url, assets.summaryMeta?.generated_at, scopeForCache)
    : null
  const r2SummaryKey = hasR2Bucket(env)
    ? await buildSummaryR2Key(assets.summaryMeta?.generated_at, scopeForCache)
    : null

  if (!force) {
    if (cache && cacheKey) {
      try {
        const cached = await cache.match(cacheKey)
        if (cached) {
          const cachedPayload = await cached.json()
          return jsonResponse({ ...cachedPayload, hit: true, cached: true }, 200)
        }
      } catch {
        // ignore cache read failures
      }
    }

    if (r2SummaryKey) {
      try {
        const r2Obj = await env.METRICS_BUCKET.get(r2SummaryKey)
        if (r2Obj) {
          const persistedPayload = await readR2Json(r2Obj)
          if (persistedPayload && persistedPayload.ok) {
            await writeEdgeSummaryCache(cache, cacheKey, persistedPayload)
            return jsonResponse({ ...persistedPayload, hit: true, cached: true, persisted: true }, 200)
          }
        }
      } catch {
        // ignore R2 read failures and proceed
      }
    }
  }

  if (cacheOnly) {
    return jsonResponse({ ok: true, hit: false, cached: false }, 200)
  }

  const prepared = prepareCommitsForSummary(assets.commitLog, assets.summaryMeta, {
    from,
    to,
    people,
    repos,
    includeAutomation,
  })

  if (prepared.totalCommits === 0) {
    return jsonResponse({
      ok: true,
      cached: false,
      provider: config.provider,
      model: config.model,
      fallback_used: false,
      generated_at: new Date().toISOString(),
      scope: { from, to, people, repos, includeAutomation },
      stats: {
        total_commits: 0,
        total_points: 0,
        signal_points: 0,
        filtered_noise: 0,
        unique_items: 0,
        analyzed_items: 0,
        truncated: false,
        people: [],
      },
      headline: 'No Git commits matched the selected timeframe and members.',
      topics: [],
    })
  }

  try {
    const messages = buildSummaryMessages(prepared, { from, to })
    const llmResult = await generateWithFallback(config, env, messages, fetchImpl)
    const normalized = normalizeSummaryOutput(llmResult.parsed, prepared)

    const responsePayload = {
      ok: true,
      cached: false,
      provider: llmResult.provider,
      model: llmResult.model,
      fallback_used: llmResult.fallback_used,
      generated_at: new Date().toISOString(),
      scope: { from, to, people, repos, includeAutomation },
      stats: {
        total_commits: prepared.totalCommits,
        total_points: prepared.totalPoints,
        signal_points: prepared.signalPoints,
        filtered_noise: prepared.filteredNoiseCount,
        unique_items: prepared.uniqueItemCount,
        analyzed_items: prepared.promptItemCount,
        truncated: prepared.truncated,
        people: prepared.peopleStats,
      },
      headline: normalized.headline,
      topics: normalized.topics,
    }

    if (normalized.topics.length > 0) {
      if (r2SummaryKey && typeof env.METRICS_BUCKET.put === 'function') {
        try {
          await env.METRICS_BUCKET.put(r2SummaryKey, JSON.stringify(responsePayload), {
            httpMetadata: { contentType: 'application/json; charset=utf-8' },
            customMetadata: {
              generated_at: String(assets.summaryMeta?.generated_at || ''),
              from,
              to,
            },
          })
          responsePayload.persisted = true
        } catch {
          // ignore R2 write failures
        }
      }
      await writeEdgeSummaryCache(cache, cacheKey, responsePayload)
    }

    return jsonResponse(responsePayload, 200)
  } catch (err) {
    return jsonResponse({
      ok: false,
      configured: true,
      error: err instanceof Error ? err.message : 'Failed to generate AI summary.',
    }, 502)
  }
}

async function handleRefreshStatus(request, env, fetchImpl = fetch) {
  if (request.method !== 'GET') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, { Allow: 'GET' })
  }
  const config = getRefreshConfig(env)
  if (!config.token) {
    return jsonResponse({ configured: false, active: false, run: null })
  }
  try {
    const latest = await fetchLatestRun(config, fetchImpl)
    if (latest.error) {
      return jsonResponse({ configured: true, active: false, run: null, error: latest.error }, 502)
    }
    const run = summarizeRun(latest.run)
    return jsonResponse({
      configured: true,
      active: Boolean(run && ACTIVE_RUN_STATUSES.has(run.status)),
      run,
    })
  } catch {
    return jsonResponse({ configured: true, active: false, run: null, error: 'Failed to reach GitHub Actions.' }, 502)
  }
}

async function handleRefreshTrigger(request, url, env, fetchImpl = fetch) {
  if (request.method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, { Allow: 'POST' })
  }
  if (!isSameOriginRequest(request, url)) {
    return jsonResponse({ ok: false, error: 'Cross-origin refresh requests are not allowed.' }, 403)
  }

  const config = getRefreshConfig(env)
  if (!config.token) {
    return jsonResponse({
      ok: false,
      configured: false,
      error: 'Refresh trigger is not configured on this worker.',
    }, 503)
  }

  try {
    const latest = await fetchLatestRun(config, fetchImpl)
    if (latest.error) {
      return jsonResponse({ ok: false, configured: true, error: latest.error }, 502)
    }

    const latestRun = summarizeRun(latest.run)
    if (latestRun && ACTIVE_RUN_STATUSES.has(latestRun.status)) {
      return jsonResponse({
        ok: true,
        configured: true,
        state: 'already_running',
        run: latestRun,
      }, 202)
    }

    if (latestRun && latestRun.conclusion === 'success' && config.cooldownSeconds > 0) {
      const finishedAt = Date.parse(latestRun.updated_at || latestRun.created_at)
      if (Number.isFinite(finishedAt)) {
        const elapsedSeconds = Math.floor((Date.now() - finishedAt) / 1000)
        if (elapsedSeconds >= 0 && elapsedSeconds < config.cooldownSeconds) {
          return jsonResponse({
            ok: true,
            configured: true,
            state: 'recently_refreshed',
            retry_after_seconds: config.cooldownSeconds - elapsedSeconds,
            run: latestRun,
          }, 200)
        }
      }
    }

    const dispatchUrl = `https://api.github.com/repos/${config.repo}/actions/workflows/${encodeURIComponent(config.workflow)}/dispatches`
    const dispatchResponse = await fetchImpl(dispatchUrl, {
      method: 'POST',
      headers: {
        ...githubHeaders(config.token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: config.ref }),
    })

    if (!dispatchResponse.ok) {
      return jsonResponse({
        ok: false,
        configured: true,
        error: `GitHub workflow dispatch failed (HTTP ${dispatchResponse.status}).`,
      }, 502)
    }

    return jsonResponse({
      ok: true,
      configured: true,
      state: 'dispatched',
      dispatched_at: new Date().toISOString(),
      previous_run_id: latestRun?.id ?? null,
    }, 202)
  } catch {
    return jsonResponse({ ok: false, configured: true, error: 'Failed to trigger refresh workflow.' }, 502)
  }
}

async function timingSafeTokenEqual(provided, expected) {
  const encoder = new TextEncoder()
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(String(provided))),
    crypto.subtle.digest('SHA-256', encoder.encode(String(expected))),
  ])
  const bytesA = new Uint8Array(a)
  const bytesB = new Uint8Array(b)
  let diff = 0
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i]
  }
  return diff === 0
}

async function handleMetricsPublish(request, url, env) {
  if (request.method !== 'PUT') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, 405, { Allow: 'PUT' })
  }

  const expectedToken = String(env?.METRICS_PUBLISH_TOKEN ?? '').trim()
  if (!expectedToken) {
    return jsonResponse({ ok: false, error: 'Metrics publish endpoint is not configured.' }, 503)
  }

  const authHeader = String(request.headers.get('Authorization') ?? '').trim()
  const match = /^Bearer\s+(.+)$/i.exec(authHeader)
  if (!match || !(await timingSafeTokenEqual(match[1].trim(), expectedToken))) {
    return jsonResponse({ ok: false, error: 'Unauthorized.' }, 401)
  }

  const key = url.pathname.slice(METRICS_PUBLISH_PREFIX.length)
  if (!METRICS_JSON_PATHS.has(`/${key}`)) {
    return jsonResponse({ ok: false, error: `Unsupported metrics artifact: ${key}` }, 400)
  }

  if (!hasR2Bucket(env) || typeof env.METRICS_BUCKET.put !== 'function') {
    return jsonResponse({ ok: false, error: 'R2 metrics bucket is not bound on this worker.' }, 503)
  }

  let payloadBytes
  try {
    payloadBytes = await request.arrayBuffer()
  } catch {
    return jsonResponse({ ok: false, error: 'Failed to read upload body.' }, 400)
  }

  if (!payloadBytes || payloadBytes.byteLength === 0) {
    return jsonResponse({ ok: false, error: 'Upload body must not be empty.' }, 400)
  }

  const firstByte = new Uint8Array(payloadBytes, 0, Math.min(32, payloadBytes.byteLength))
  const prefix = new TextDecoder().decode(firstByte).trimStart()
  if (!prefix.startsWith('{') && !prefix.startsWith('[')) {
    return jsonResponse({ ok: false, error: 'Upload body must be valid JSON.' }, 400)
  }

  try {
    const stored = await env.METRICS_BUCKET.put(key, payloadBytes, {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      customMetadata: { published_at: new Date().toISOString() },
    })
    return jsonResponse({
      ok: true,
      key,
      size: payloadBytes.byteLength,
      etag: stored?.httpEtag ?? null,
    }, 200)
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to write metrics to R2.',
    }, 502)
  }
}

export async function handleRequest(request, env, fetchImpl = fetch) {
  const url = new URL(request.url)
  if (url.pathname === '/api/refresh/status') {
    return handleRefreshStatus(request, env, fetchImpl)
  }
  if (url.pathname === '/api/refresh') {
    return handleRefreshTrigger(request, url, env, fetchImpl)
  }
  if (url.pathname === '/api/ai-summary/status') {
    return handleAISummaryStatus(request, env)
  }
  if (url.pathname === '/api/ai-summary') {
    return handleAISummary(request, url, env, fetchImpl)
  }
  if (url.pathname.startsWith(METRICS_PUBLISH_PREFIX)) {
    return handleMetricsPublish(request, url, env)
  }

  const pathname = url.pathname === '/' ? '/index.html' : url.pathname
  if (METRICS_JSON_PATHS.has(pathname)) {
    const r2Response = await serveMetricsFromR2(request, pathname, env)
    if (r2Response) return r2Response
  }

  const assetUrl = new URL(pathname, request.url)
  let response = await env.ASSETS.fetch(new Request(assetUrl, request))

  if (response.status === 404 && request.method === 'GET' && request.headers.get('accept')?.includes('text/html')) {
    response = await env.ASSETS.fetch(new Request(new URL('/index.html', request.url), request))
    return withHeaders(response, '/index.html')
  }

  return withHeaders(response, pathname)
}

export default {
  async fetch(request, env) {
    return handleRequest(request, env)
  },
}
