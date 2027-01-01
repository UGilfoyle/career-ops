/**
 * resume-skills-html.mjs — Technical Skills HTML as bullet list.
 * IDE assistants (Cursor, Claude Code, ChatGPT, Copilot) are NEVER skills.
 */

import {
  cleanSkillToken,
  extractJdTechKeywords,
  isEditorIdeTool,
  isEmployerBrandKeyword,
  isJunkKeyword,
  isWeavableKeyword,
  keywordAppearsInJd,
  isDomainSkillPhrase,
  isApprovedSkillPhrase,
} from './jd-keyword-align.mjs';

export { cleanSkillToken };

/** AWS product crumbs — never list beside a top-level AWS skill. */
const AWS_SERVICE_CRUMBS = new Set([
  'iam', 'lambda', 'aurora', 'vpc', 'sqs', 'sns', 's3', 'ec2', 'ecs', 'fargate',
  'cloudfront', 'cloudformation', 'route 53', 'route53', 'api gateway',
]);

/** Languages we only list when the profile actually proves them. */
const UNPROVEN_LANGUAGE_RE =
  /^(ruby|java|php|go|golang|go \(golang\)|c#|c\+\+|swift|kotlin|scala|perl|elixir|haskell)$/i;

export function isAwsServiceCrumb(text) {
  const k = cleanSkillToken(text).toLowerCase();
  if (AWS_SERVICE_CRUMBS.has(k)) return true;
  // Phrase crumbs when top-level AWS is already listed
  if (/^aws[-\s]?based$/i.test(k)) return true;
  if (/^aws\s+serverless(\s+architectures?)?$/i.test(k)) return true;
  if (/^aws\s+cloud\s+infrastructure$/i.test(k)) return true;
  if (/^aws\s+services?$/i.test(k)) return true;
  return false;
}

export function isUnprovenLanguageSkill(text) {
  return UNPROVEN_LANGUAGE_RE.test(cleanSkillToken(text));
}

const TECH_PATTERNS = [
  /\b(java(?:script)?|python|typescript|go(?:lang)?|rust|ruby|c\+\+|c#|\.net|kotlin|swift|scala|php|perl|elixir|haskell|dart|r\b|sql|graphql|html|css|sass|less)\b/i,
  /\b(react|angular|vue|svelte|next\.?js|nuxt|nest\.?js|express|fastapi|flask|django|spring|rails|laravel|gin|echo|fiber|fastify|hono|remix|gatsby|astro|node\.?js|deno|bun)\b/i,
  /\b(postgres|postgresql|mysql|mariadb|mongo(?:db)?|redis|dynamodb|aurora|cockroach|cassandra|elastic|opensearch|sqlite|supabase|neon|firebase|firestore|couchdb|neo4j|memcached|influxdb|pgvector|vector\s*(?:db|databases?))\b/i,
  /\b(aws|gcp|azure|cloudflare|vercel|heroku|digital\s?ocean|ecs|ec2|ecr|lambda|fargate|s3|rds|cognito|cloudfront|bedrock|route\s?53|iam|vpc|sqs|sns|step\s?functions|api\s?gateway|cloud\s?run|cloud\s?functions|bigquery|pubsub|terraform|pulumi|cdk|cloudformation|cloudwatch|cloudtrail|boto3|ansible)\b/i,
  /\b(docker|kubernetes|k8s|helm|istio|envoy|nginx|haproxy|traefik|ci\/cd|jenkins|github\s?actions|gitlab\s?ci|circle\s?ci|argo\s?cd|flux|buildkite|drone|prometheus|grafana|datadog|new\s?relic|pagerduty|splunk|elk|loki|jaeger|opentelemetry|codepipeline|codebuild|secrets\s?manager|guardduty|firecracker|gvisor)\b/i,
  /\b(kafka|rabbitmq|nats|pulsar|flink|spark|pyspark|airflow|dbt|snowflake|redshift|bigquery|databricks|azure\s?data\s?factory|\badf\b|mlflow|sagemaker|pytorch|tensorflow|langchain|langgraph|llamaindex|openai|hugging\s?face|llms?|rag|mcp|model\s?context\s?protocol|vllm|ray|embeddings?|tool\s*calling|agentic\s*workflows?|evals?|rlhf|pinecone|weaviate|qdrant|milvus|chromadb|apache\s*camel)\b/i,
  /\b(jest|vitest|mocha|pytest|cypress|playwright|puppeteer|cheerio|selenium|postman|swagger|openapi|storybook|webpack|vite|esbuild|turbopack|rollup|parcel|pnpm|yarn|npm|git|jira|confluence|linear|notion|figma|slack|gdb|valgrind|uml|3gpp|module\s*federation)\b/i,
  /\b(rest\s?api|grpc|websocket|server-?sent\s*events|sse|oauth|jwt|saml|sso|rbac|rls|cors|cdn|dns|tls|ssl|http\/2|http\/3|protobuf|avro|parquet|tcp\/ip|mqtt|iot)\b/i,
  /\b(workato|mulesoft|boomi|ipaas|celigo|zapier|salesforce|workday|netsuite|servicenow|soap|webhooks?|middleware|runbooks?|sla)\b/i,
  /\b(microservices?|system\s?design|system\s?architecture|software\s?architecture|backend\s?architecture|cloud\s?architecture|data\s?modeling|database\s?design|api\s?design|event-?driven(?:\s+architecture)?|distributed\s+systems|observability|ci\/cd|devops|sre|etl|orm|scd|unit\s+testing|integration\s+testing|agile|scrum|kanban|infrastructure\s+as\s+code|continuous\s+integration|decision\s+intelligence|industrial\s+systems|prompt\s*engineering)\b/i,
];

/** Narrative / superpower phrases — not Technical Skills bullets. */
const NARRATIVE_SKILL_RE =
  /\b(monolith-to-microservices|cost optimization|cluster optimization|high-throughput|tool integration|ai-native|superpower|ownership bar|delivery excellence|engineering velocity|transition|optimisation|optimization)\b/i;

export function isNarrativeSuperpower(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  if (NARRATIVE_SKILL_RE.test(t)) return true;
  if (t.includes(',') && t.split(',').length >= 2 && t.length > 38) return true;
  const words = t.split(/\s+/);
  if (words.length >= 6 && !TECH_PATTERNS.some((p) => p.test(t))) return true;
  return false;
}

/** Split comma-joined or slash-joined skill blobs into individual clean tokens. */
export function expandSkillTokens(items) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    let s = String(item || '').trim();
    if (!s) continue;
    // Strip common category prefixes like "AWS platform:", "Cloud platform:", "Backend:"
    s = s.replace(/^(?:AWS\s+platform|Cloud\s+platform|Backend\s*(?:& runtimes)?|Systems\s*(?:& data)?|Domain|Cloud\s*& DevOps|Architecture(?:\s*& Practices)?|Frameworks|Languages):\s*/i, '');

    const DESCRIPTIVE_STRIP = /\b(?:cloud-native microservices architecture|microservices architecture|high-throughput microservices|asynchronous high-throughput microservices|modern front-end engineering|database performance tuning|cloud deployment|contract design|asynchronous microservices|modern ui component development|query tuning|container orchestration|multi-layer caching|distributed messaging|automated testing|observability & incident response|enterprise testing standards|scalable backend apis & microservices|modern typescript front-end architecture|web application design & component architecture|scalable restful & graphql backend apis|schema modeling and query optimization|secure authentication|technical leadership|deployment reliability|performance tuning|runtime performance(?: for telemetry)?|management in production environments?)\b/gi;
    const stripped = s.replace(DESCRIPTIVE_STRIP, '').trim();

    // Split on commas
    const commaParts = stripped.split(',').map((x) => x.trim()).filter(Boolean);
    for (const cp of commaParts) {
      if (isDomainSkillPhrase(cp)) {
        out.push(cp);
        continue;
      }
      // Protect compound slash terms before splitting "/" separators (otherwise "CI/CD" splits into "Ci, Cd")
      const PROTECTED_SLASH_TERMS = [
        ['CI/CD', '__SLASH_CICD__'],
        ['TCP/IP', '__SLASH_TCPIP__'],
        ['ETL/ELT', '__SLASH_ETLELT__'],
        ['REST/SOAP', '__SLASH_RESTSOAP__'],
        ['RTO/RPO', '__SLASH_RTORPO__'],
        ['UI/UX', '__SLASH_UIUX__'],
        ['SQL/NoSQL', '__SLASH_SQLNOSQL__'],
        ['HTML/CSS', '__SLASH_HTMLCSS__'],
        ['shadcn/ui', '__SLASH_SHADCN__'],
        ['HTTP/2', '__SLASH_HTTP2__'],
        ['HTTP/3', '__SLASH_HTTP3__'],
        ['Pub/Sub', '__SLASH_PUBSUB__'],
      ];
      let masked = cp;
      for (const [term, token] of PROTECTED_SLASH_TERMS) {
        const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        masked = masked.replace(re, token);
      }
      const restoreSlash = (val) => {
        let res = val;
        for (const [term, token] of PROTECTED_SLASH_TERMS) {
          res = res.split(token).join(term);
        }
        return res;
      };
      // Split on slashes, ampersand, 'and', or 'with' between tools e.g. "Docker / LXC / Kubernetes", "Bun / Node.js", "Redis & PostgreSQL", "C# and .NET Core", "messaging with Kafka & RabbitMQ"
      if (masked.includes('/') || masked.includes('&') || /\b(?:and|with)\b/i.test(masked)) {
        const slashParts = masked.split(/\s*(?:[/&]|\b(?:and|with)\b)\s*/).map((x) => restoreSlash(x.trim())).filter(Boolean);
        for (const sp of slashParts) {
          if (sp.length >= 2 && sp.length <= 35) out.push(sp);
        }
      } else {
        const restored = restoreSlash(masked);
        if (restored.length >= 2 && restored.length <= 35) out.push(restored);
      }
    }
  }
  return out;
}

const SKILL_CANONICAL = new Map([
  ['postgresql', 'PostgreSQL'],
  ['postgres', 'PostgreSQL'],
  ['javascript', 'JavaScript'],
  ['typescript', 'TypeScript'],
  ['nodejs', 'Node.js'],
  ['node.js', 'Node.js'],
  ['bun', 'Bun'],
  ['mongodb', 'MongoDB'],
  ['graphql', 'GraphQL'],
  ['kubernetes', 'Kubernetes'],
  ['docker', 'Docker'],
  ['aws', 'AWS'],
  ['azure', 'Azure'],
  ['gcp', 'GCP'],
  ['cicd', 'CI/CD'],
  ['ci/cd', 'CI/CD'],
  ['dotnet', '.NET'],
  ['.net', '.NET'],
  ['kotlin', 'Kotlin'],
  ['java', 'Java'],
  ['c++', 'C++'],
  ['python', 'Python'],
  ['fastapi', 'FastAPI'],
  ['nestjs', 'NestJS'],
  ['nextjs', 'Next.js'],
  ['next.js', 'Next.js'],
  ['react', 'React'],
  ['reactjs', 'React'],
  ['react.js', 'React'],
  ['typeorm', 'TypeORM'],
  ['prisma', 'Prisma'],
  ['sqlalchemy', 'SQLAlchemy'],
  ['pydantic', 'Pydantic'],
  ['tailwind', 'Tailwind CSS'],
  ['shadcn/ui', 'shadcn/ui'],
  ['radix ui', 'Radix UI'],
  ['zod', 'Zod'],
  ['pubsub', 'GCP Pub/Sub'],
  ['pub/sub', 'GCP Pub/Sub'],
  ['google cloud pub/sub', 'GCP Pub/Sub'],
  ['cloud run', 'Cloud Run'],
  ['cloud sql', 'Cloud SQL'],
  ['cloud storage', 'Cloud Storage'],
  ['firebase', 'Firebase Auth'],
  ['firebase auth', 'Firebase Auth'],
  ['jwt', 'JWT'],
  ['rbac', 'RBAC'],
  ['iot', 'IoT'],
  ['mqtt', 'MQTT'],
  ['tcp/ip', 'TCP/IP'],
  ['etl', 'ETL'],
  ['elt', 'ELT'],
  ['etl/elt', 'ETL/ELT'],
  ['scd', 'SCD'],
  ['tdd', 'TDD'],
  ['orm', 'ORM'],
  ['sql', 'SQL'],
  ['nosql', 'NoSQL'],
  ['iam', 'IAM'],
  ['vpc', 'VPC'],
  ['llm', 'LLM'],
  ['llms', 'LLMs'],
  ['rag', 'RAG'],
  ['sso', 'SSO'],
  ['oauth', 'OAuth'],
  ['oauth2', 'OAuth2'],
  ['oidc', 'OIDC'],
  ['saml', 'SAML'],
  ['grpc', 'gRPC'],
  ['websocket', 'WebSockets'],
  ['websockets', 'WebSockets'],
  ['sre', 'SRE'],
  ['devops', 'DevOps'],
  ['rest/soap', 'REST/SOAP'],
  ['rto/rpo', 'RTO/RPO'],
  ['ui/ux', 'UI/UX'],
  ['github actions', 'GitHub Actions'],
  ['gitlab ci', 'GitLab CI'],
  ['airflow', 'Apache Airflow'],
  ['apache airflow', 'Apache Airflow'],
  ['openai', 'OpenAI API'],
  ['openai api', 'OpenAI API'],
  ['typescript frontend', 'TypeScript'],
  ['node.js services', 'Node.js'],
  ['nodejs services', 'Node.js'],
  ['langchain', 'LangChain'],
  ['langgraph', 'LangGraph'],
  ['llamaindex', 'LlamaIndex'],
  ['gdb', 'GDB'],
  ['valgrind', 'Valgrind'],
  ['redis', 'Redis'],
  ['kafka', 'Kafka'],
  ['microservices', 'Microservices'],
  ['system design', 'System Design'],
  ['rest api', 'RESTful APIs'],
  ['rest apis', 'RESTful APIs'],
  ['rest', 'RESTful APIs'],
  ['restful api', 'RESTful APIs'],
  ['restful apis', 'RESTful APIs'],
  ['api design', 'API Design'],
  ['agile', 'Agile'],
  ['sql server', 'SQL Server'],
  ['scala', 'Scala'],
  ['scala a plus', 'Scala'],
  ['mulesoft', 'MuleSoft'],
  ['netsuite', 'NetSuite'],
  ['ipaas', 'iPaaS'],
  ['servicenow', 'ServiceNow'],
  ['workato', 'Workato'],
  ['workday', 'Workday'],
  ['salesforce', 'Salesforce'],
  ['boomi', 'Boomi'],
  ['dell boomi', 'Dell Boomi'],
  ['soap', 'SOAP'],
  ['sla', 'SLA'],
  ['bi platforms', 'BI Platforms'],
  ['data platforms', 'Data Platforms'],
  ['cloudformation', 'CloudFormation'],
  ['cloudwatch', 'CloudWatch'],
  ['ec2', 'EC2'],
  ['ecs', 'ECS'],
  ['ecr', 'ECR'],
  ['fargate', 'Fargate'],
  ['rds', 'Amazon RDS'],
  ['amazon rds', 'Amazon RDS'],
  ['cognito', 'Cognito'],
  ['cloudfront', 'CloudFront'],
  ['api gateway', 'API Gateway'],
  ['bedrock', 'Amazon Bedrock'],
  ['amazon bedrock', 'Amazon Bedrock'],
  ['sse', 'Server-Sent Events'],
  ['server-sent events', 'Server-Sent Events'],
  ['vitest', 'Vitest'],
  ['vite', 'Vite'],
  ['pytest', 'pytest'],
  ['firecracker', 'Firecracker'],
  ['gvisor', 'gVisor'],
  ['pytorch', 'PyTorch'],
  ['pyspark', 'PySpark'],
  ['dbt', 'dbt'],
  ['mcp', 'MCP'],
  ['model context protocol', 'MCP'],
  ['pgvector', 'pgvector'],
  ['vllm', 'vLLM'],
  ['ray', 'Ray'],
  ['opentelemetry', 'OpenTelemetry'],
  ['vector db', 'Vector Databases'],
  ['vector databases', 'Vector Databases'],
  ['agentic workflows', 'Agentic Workflows'],
  ['tool calling', 'Tool Calling'],
  ['embeddings', 'Embeddings'],
  ['rlhf', 'RLHF'],
  ['evals', 'Evals'],
  ['infrastructure as code', 'Infrastructure as Code'],
  ['source-to-target validation', 'Source-to-Target Validation'],
  ['monitoring & alerting', 'Monitoring & Alerting'],
  ['event-driven architecture microservices', 'Event-Driven Architecture'],
  ['event-driven microservices', 'Event-Driven Architecture'],
  ['event-driven architecture', 'Event-Driven Architecture'],
  ['event-driven', 'Event-Driven Architecture'],
]);

export function normalizeSkillLabel(text) {
  let s = cleanSkillToken(text);
  if (!s) return '';
  // Clean typos and weird phrases
  s = s.replace(/\btypescrip\b/i, 'TypeScript');
  s = s.replace(/^react\s+using\s+typescrip(?:t)?$/i, 'React');
  s = s.replace(/\b(?:management in production environments?|deployment reliability|performance tuning|runtime performance(?: for telemetry)?)\b/gi, '').trim();
  const lower = s.toLowerCase();
  if (SKILL_CANONICAL.has(lower)) return SKILL_CANONICAL.get(lower);
  if (s.split(/\s+/).length <= 4 && !/[A-Z]{2,}/.test(s.slice(1))) {
    return s
      .split(/\s+/)
      .map((w, idx) => {
        const wl = w.toLowerCase();
        if (SKILL_CANONICAL.has(wl)) {
          const canon = SKILL_CANONICAL.get(wl);
          // Only apply single-word canonical maps inside multi-word phrases so "event-driven" does not expand twice
          if (!canon.includes(' ')) return canon;
        }
        if (wl === 'event-driven') return 'Event-Driven';
        if (idx > 0 && /^(?:as|and|or|of|for|in|to|the|with)$/i.test(wl)) return wl;
        if (wl === 'api') return 'API';
        if (wl === 'apis') return 'APIs';
        return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
      })
      .join(' ');
  }
  return s;
}

export function isTechStackSkill(text, jdText = '') {
  const t = cleanSkillToken(text);
  if (!t || isEditorIdeTool(t) || isJunkKeyword(t)) return false;
  if (isEmployerBrandKeyword(t, jdText)) return false;
  if (isNarrativeSuperpower(t)) return false;
  // Company chrome falsely matching Express inside "American Express"
  if (/\bamerican\s+express\b/i.test(t)) return false;
  if (/^express$/i.test(t) === false && /\bexpress\b/i.test(t) && /\bamerican\b/i.test(t)) return false;
  // .NET / C# / C++ — leading punctuation breaks \\b in TECH_PATTERNS
  if (/^\.?net(?:\s*core)?$/i.test(t) || /^c#$/i.test(t) || /^c\+\+$/i.test(t)) return true;
  if (t.length > 42 && /\b(transition|optimization|optimisation|integration|ownership|design)\b/i.test(t)) {
    return false;
  }
  if (isDomainSkillPhrase(t) || isApprovedSkillPhrase(t)) return true;
  if (jdText && keywordAppearsInJd(t, jdText)) return true;
  if (t.length <= 30 && t.split(/\s+/).length <= 3) {
    return TECH_PATTERNS.some((p) => p.test(t));
  }
  return TECH_PATTERNS.some((p) => p.test(t));
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function collapseAwsCrumbs(items, jdText = '') {
  const list = (items || []).map(String);
  const jd = String(jdText || '').toLowerCase();
  const hasAws = list.some((s) => /^aws$/i.test(cleanSkillToken(s)) || /^amazon web services$/i.test(s));
  if (!hasAws) {
    // Still normalize phrase crumbs to bare AWS when nothing else is present
    return list.map((s) => {
      if (isAwsServiceCrumb(s) && /^aws\b/i.test(s)) return 'AWS';
      return s;
    });
  }
  return list.filter((s) => {
    const token = cleanSkillToken(s);
    const isCrumb = isAwsServiceCrumb(s) || /^aws\b.+/i.test(token);
    if (!isCrumb) return true;
    const k = token.toLowerCase();
    return k.length >= 3 && jd.includes(k);
  });
}

function skillsCategoryLines(items, jdText = '') {
  const seen = new Set();
  const unique = [];
  for (const raw of collapseAwsCrumbs(items, jdText)) {
    const label = normalizeSkillLabel(raw);
    if (!label || isNarrativeSuperpower(label)) continue;
    if (/[()[\]{}]/.test(label) && ((label.match(/[([{]/g) || []).length !== (label.match(/[)\]}]/g) || []).length)) {
      continue;
    }
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(label);
  }
  if (!unique.length) return '';

  // Drop subsumed generic/duplicate labels when a cleaner equivalent is already listed
  const lowerSet = new Set(unique.map((u) => u.toLowerCase()));
  const dedupedUnique = unique.filter((label) => {
    const k = label.toLowerCase();
    if (k === 'microservices' && lowerSet.has('microservices architecture')) return false;
    if (k === 'ci/cd pipelines' && lowerSet.has('ci/cd')) return false;
    if (k === 'restful api design' && lowerSet.has('restful apis')) return false;
    if (k === 'scd handling' && lowerSet.has('scd')) return false;
    if (k === 'redux state management' && lowerSet.has('redux')) return false;
    if (k === 'redis caching' && lowerSet.has('redis')) return false;
    return true;
  });

  const buckets = {
    Integrations: [],
    Languages: [],
    Frameworks: [],
    Databases: [],
    Cloud: [],
    Other: [],
  };
  for (const label of dedupedUnique) {
    buckets[skillCategory(label)].push(label);
  }

  const jdLower = String(jdText || '').toLowerCase();
  const isJava = lowerSet.has('java') || lowerSet.has('spring boot');
  const isDotNet = lowerSet.has('.net') || lowerSet.has('.net core') || lowerSet.has('c#') || lowerSet.has('asp.net');
  const isIntegration = /\b(integration engineer|integration developer|ipaas|mulesoft|workato|boomi)\b/i.test(jdLower);

  // Base tech stack foundation: foundational categories must never be completely empty
  const CORE_FOUNDATION_STACK = {
    Languages: isJava ? ['Java', 'TypeScript'] : (isDotNet ? ['C#', 'SQL'] : ['TypeScript', 'Python']),
    Frameworks: isJava ? ['Spring Boot', 'React'] : (isDotNet ? ['.NET Core', 'ASP.NET Core'] : ['Node.js', 'Express']),
    Databases: isDotNet ? ['SQL Server', 'PostgreSQL', 'Redis'] : ['PostgreSQL', 'MongoDB', 'Redis'],
    Cloud: isDotNet ? ['Azure', 'Docker'] : ['AWS', 'Docker'],
  };

  for (const [cat, defaults] of Object.entries(CORE_FOUNDATION_STACK)) {
    // Require a core relational/document DB (not just "Vector Databases" / "DynamoDB")
    const hasConcrete = cat === 'Databases'
      ? buckets[cat].some((item) => /\b(postgres|postgresql|mongo|mongodb|mysql|redis|oracle|sqlite|cassandra|aurora|sql\s*server)\b/i.test(item))
      : buckets[cat].length > 0;
    if (!hasConcrete) {
      const allowed = defaults.filter((item) => !isEmployerBrandKeyword(item, jdText) && !isEditorIdeTool(item));
      if (allowed.length > 0) {
        buckets[cat].unshift(...allowed);
      }
    }
  }

  let order = ['Languages', 'Frameworks', 'Databases', 'Cloud', 'Integrations', 'Other'];
  const isFullstack = /\b(full[-\s]?stack|frontend|front[-\s]?end|ui engineer|web developer)\b/i.test(jdLower);
  if (isIntegration) {
    order = ['Integrations', 'Languages', 'Frameworks', 'Databases', 'Cloud', 'Other'];
  } else if (isFullstack || isJava || isDotNet) {
    order = ['Languages', 'Frameworks', 'Databases', 'Cloud', 'Integrations', 'Other'];
  } else if (/\b(devops|sre|site reliability|cloud engineer|platform engineer|infrastructure engineer|aws platform)\b/i.test(jdLower)) {
    order = ['Cloud', 'Languages', 'Frameworks', 'Databases', 'Integrations', 'Other'];
  } else if (/\b(data engineer|etl|data platform|data warehouse|databricks|snowflake|pyspark|bigquery)\b/i.test(jdLower)) {
    order = ['Databases', 'Languages', 'Cloud', 'Frameworks', 'Integrations', 'Other'];
  } else if (/\b(ai engineer|llm|machine learning|ml engineer|rag|generative ai)\b/i.test(jdLower)) {
    order = ['Frameworks', 'Languages', 'Cloud', 'Databases', 'Integrations', 'Other'];
  }
  return order
    .filter((name) => buckets[name].length)
    .map((name) => {
      const displayLabel = name === 'Other'
        ? 'Architecture & Practices'
        : name === 'Integrations'
          ? 'Integrations & Platforms'
          : name;
      return `<div class="skill-line"><span class="skill-label">${displayLabel}:</span> ${escapeHtml(buckets[name].join(', '))}</div>`;
    })
    .join('');
}

function skillCategory(label) {
  const k = String(label || '').toLowerCase().replace(/\.js$/i, 'js');
  if (
    /^(workato|mulesoft|boomi|dell\s*boomi|ipaas|celigo|zapier|salesforce|workday|netsuite|servicenow|soap|webhooks?|middleware|bi\s*platforms|data\s*platforms)$/i.test(k)
  ) {
    return 'Integrations';
  }
  if (
    /^(javascript|typescript|python|java|go|golang|rust|ruby|php|c\+\+|c#|csharp|kotlin|swift|scala|sql|html|css|sass|less)$/i.test(k)
    || /^(javascript|typescript|python|java)\b/.test(k)
  ) {
    return 'Languages';
  }
  if (
    /^(nodejs|node\.js|react|reactjs|react\.js|vue|vuejs|vue\.js|angular|angularjs|angular\.js|express|fastapi|flask|django|spring|spring\s*boot|spring\s*framework|\.?net|\.?net\s*core|asp\.net|asp\.net\s*core|entity\s*framework|nextjs|next\.js|nestjs|nest\.js|rails|laravel|fastify|hono|remix|svelte|puppeteer|cheerio|playwright|selenium|vitest|pytest|jest|vite|apache\s*camel|graphql|apollo|redux|mobx|tailwind|tailwind\s*css|bootstrap|material\s*ui|mui|langchain|langgraph|llamaindex|pytorch|tensorflow|vllm|ray)$/i.test(k)
    || /^(node\.?js|react|express|fastapi|django|flask|next|nest|spring|vue|angular|\.?net\b|asp\.net|entity\s*framework)/i.test(k)
  ) {
    return 'Frameworks';
  }
  if (
    /^(postgres|postgresql|mysql|mariadb|mongo|mongodb|redis|oracle|dynamodb|sqlite|chromadb|cassandra|elasticsearch|opensearch|supabase|firestore|sql\s*server|mssql|azure\s*sql|pgvector|vector\s*(?:db|databases?))$/i.test(k)
  ) {
    return 'Databases';
  }
  if (
    /^(aws|gcp|azure|docker|kubernetes|k8s|terraform|cloudformation|cloudwatch|iam|vpc|boto3|jenkins|linux|ci\/cd|ecs|ec2|lambda|s3|ecr|cloudfront|api\s*gateway|rds|cognito|bedrock|openshift|webpack|parcel|git|github\s*actions|gitlab\s*ci|prometheus|grafana|opentelemetry)$/i.test(k)
    || /^(aws|azure|gcp|docker|kubernetes|terraform|cloudformation|cloudwatch|infrastructure\s*as\s*code|continuous\s*integration)\b/.test(k)
  ) {
    return 'Cloud';
  }
  return 'Other';
}

/**
 * Build Technical Skills as labeled category rows (Languages / Frameworks / Databases / Cloud).
 * Never unpacks IDE assistants from parentheticals like "(Cursor, Claude Code, GPTs)".
 * Never emits employer brands (American Express → Express).
 */
export function sanitizeCompetencyList(items, jdText = '') {
  const out = [];
  const seen = new Set();
  for (const raw of expandSkillTokens(Array.isArray(items) ? items : [])) {
    const s = cleanSkillToken(raw);
    if (!s) continue;
    if (isEditorIdeTool(s) || isJunkKeyword(s) || isEmployerBrandKeyword(s, jdText)) continue;
    if (isNarrativeSuperpower(s) || !isTechStackSkill(s, jdText)) continue;
    if (isUnprovenLanguageSkill(s)) {
      // Reject languages like Ruby, PHP, Django from footer spam unless JD explicitly requires it AND it's not a generic listing
      if (jdText && !keywordAppearsInJd(s, jdText)) continue;
    }
    const label = normalizeSkillLabel(s);
    const key = label.toLowerCase();
    if (!label || seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

/** Pull real tech tokens from CV/profile text so master resumes aren't empty or JD-junk. */
export function extractTechFromTexts(texts, limit = 16) {
  const blob = (Array.isArray(texts) ? texts : [texts])
    .map((t) => String(t || '').trim())
    .filter(Boolean)
    .join('\n');
  if (blob.length < 30) return [];
  // Resume bullet text is NOT a job description — never use it to justify unproven language skills (C#, Golang, Ruby)
  const extracted = extractJdTechKeywords(blob, limit);
  const filtered = extracted.filter((tok) => !isUnprovenLanguageSkill(tok));
  return sanitizeCompetencyList(filtered);
}

export function renderCategorizedSkills(profileSuperpowers, tailoredCompetencies, jdText = '') {
  const superpowers = expandSkillTokens(Array.isArray(profileSuperpowers) ? profileSuperpowers : []);
  const competencies = sanitizeCompetencyList(
    Array.isArray(tailoredCompetencies) ? tailoredCompetencies : [],
    jdText,
  );
  if (superpowers.length === 0 && competencies.length === 0) return '';

  const fromProfile = [];
  const existingLower = new Set();
  for (const sp of superpowers) {
    const s = String(sp || '').trim();
    if (!s || existingLower.has(s.toLowerCase()) || isNarrativeSuperpower(s)) continue;
    if (isEditorIdeTool(s) || isEmployerBrandKeyword(s, jdText)) continue;
    const parenMatch = s.match(/\(([^)]+)\)/);
    if (parenMatch) {
      for (const tech of parenMatch[1].split(',').map((t) => t.trim()).filter(Boolean)) {
        if (isEditorIdeTool(tech) || isJunkKeyword(tech) || isEmployerBrandKeyword(tech, jdText)) continue;
        if (jdText && !keywordAppearsInJd(tech, jdText)) continue;
        if (!existingLower.has(tech.toLowerCase()) && isTechStackSkill(tech)) {
          fromProfile.push(tech);
          existingLower.add(tech.toLowerCase());
        }
      }
    }
    const cleanedSp = s.replace(/\s*\([^)]*\)\s*/g, '').trim();
    if (
      cleanedSp
      && !isEditorIdeTool(cleanedSp)
      && !isEmployerBrandKeyword(cleanedSp, jdText)
      && !existingLower.has(cleanedSp.toLowerCase())
      && !/^ai-?native tool integration$/i.test(cleanedSp)
      && isTechStackSkill(cleanedSp)
      && (!jdText || keywordAppearsInJd(cleanedSp, jdText))
    ) {
      fromProfile.push(cleanedSp);
      existingLower.add(cleanedSp.toLowerCase());
    }
  }

  // Explicit / weaved competencies first so Technical Skills match the candidate's chosen stack, then backfill with extracted tech
  const uniqueTech = sanitizeCompetencyList([...fromProfile, ...competencies], jdText).slice(0, 30);
  if (uniqueTech.length) return skillsCategoryLines(uniqueTech, jdText);

  const fallback = sanitizeCompetencyList([...fromProfile, ...competencies, ...superpowers], jdText).slice(0, 24);
  return skillsCategoryLines(fallback, jdText);
}
