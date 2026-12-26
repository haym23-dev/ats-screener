// builds a copy-pasteable prompt the user can hand to any external AI model
// (ChatGPT, Claude, Gemini, ...) to rewrite their resume and raise the ATS
// scores reported by the scan.
//
// pure function: same input produces the same output, no LLM calls. works on
// both the LLM scoring path and the deterministic rule-based fallback.
// unit-tested in tests/unit/suggestions/build-remediation-prompt.test.ts.

import type { ScoreResult, Suggestion, StructuredSuggestion } from '../scorer/types';

export interface RemediationPromptInput {
	/** raw resume text as parsed on the client. may be empty when a scan is loaded from history */
	resumeText: string;
	/** the job description the scan was run against, if any */
	jobDescription?: string;
	/** per-platform scoring results */
	results: ScoreResult[];
}

const IMPACT_RANK: Record<StructuredSuggestion['impact'], number> = {
	critical: 4,
	high: 3,
	medium: 2,
	low: 1
};

// caps keep the prompt a reasonable size to paste into a chat window
const MAX_FIXES = 5;
const MAX_MISSING_KEYWORDS = 15;
const MAX_WEAKEST_PLATFORMS = 3;
const MAX_PROMPT_RESUME_CHARS = 12_000;

function isStructured(s: Suggestion): s is StructuredSuggestion {
	return typeof s !== 'string' && typeof s.summary === 'string' && s.summary.length > 0;
}

// dedupe structured suggestions across platforms (case-insensitive summary),
// keep the first-seen entry, highest impact first, capped at MAX_FIXES
function collectFixes(results: ScoreResult[]): StructuredSuggestion[] {
	const byKey = new Map<string, StructuredSuggestion>();
	for (const result of results) {
		for (const suggestion of result.suggestions) {
			if (!isStructured(suggestion)) continue;
			const key = suggestion.summary.trim().toLowerCase();
			if (!byKey.has(key)) byKey.set(key, suggestion);
		}
	}
	return [...byKey.values()]
		.sort((a, b) => (IMPACT_RANK[b.impact] ?? 0) - (IMPACT_RANK[a.impact] ?? 0))
		.slice(0, MAX_FIXES);
}

// aggregate missing keywords across platforms, most-frequently-missing first,
// deduped case-insensitively (first spelling wins), capped
function collectMissingKeywords(results: ScoreResult[]): string[] {
	const counts = new Map<string, { label: string; count: number }>();
	for (const result of results) {
		for (const raw of result.breakdown.keywordMatch.missing) {
			const label = raw.trim();
			if (!label) continue;
			const key = label.toLowerCase();
			const existing = counts.get(key);
			if (existing) existing.count += 1;
			else counts.set(key, { label, count: 1 });
		}
	}
	return [...counts.values()]
		.sort((a, b) => b.count - a.count)
		.slice(0, MAX_MISSING_KEYWORDS)
		.map((entry) => entry.label);
}

function averageScore(results: ScoreResult[]): number {
	if (results.length === 0) return 0;
	return Math.round(results.reduce((sum, r) => sum + r.overallScore, 0) / results.length);
}

export function buildRemediationPrompt(input: RemediationPromptInput): string {
	const { resumeText, jobDescription, results } = input;

	const avg = averageScore(results);
	const weakest = [...results]
		.sort((a, b) => a.overallScore - b.overallScore)
		.slice(0, MAX_WEAKEST_PLATFORMS);
	const missingKeywords = collectMissingKeywords(results);
	const fixes = collectFixes(results);

	const lines: string[] = [];

	lines.push(
		'You are an expert resume writer and ATS (applicant tracking system) optimization specialist.'
	);
	lines.push('');
	lines.push(
		'Rewrite my resume below so it scores higher on ATS platforms while staying completely truthful. Do not invent jobs, dates, degrees, certifications, or metrics I did not provide.'
	);
	lines.push('');

	lines.push('## What the ATS scan found');
	lines.push(
		`- Average score: ${avg}/100 across ${results.length} system${results.length === 1 ? '' : 's'}`
	);
	if (weakest.length > 0) {
		lines.push('- Weakest platforms (fix these first):');
		for (const r of weakest) {
			lines.push(`  - ${r.system}: ${r.overallScore}/100`);
		}
	}
	lines.push('');

	if (missingKeywords.length > 0) {
		lines.push('## Missing keywords to work in naturally');
		lines.push(missingKeywords.join(', '));
		lines.push('');
	}

	if (fixes.length > 0) {
		lines.push('## Specific fixes');
		fixes.forEach((fix, i) => {
			lines.push(`${i + 1}. [${fix.impact}] ${fix.summary}`);
			for (const detail of fix.details) {
				lines.push(`   - ${detail}`);
			}
			if (fix.platforms.length > 0) {
				lines.push(`   - Helps: ${fix.platforms.join(', ')}`);
			}
		});
		lines.push('');
	}

	if (jobDescription && jobDescription.trim()) {
		lines.push('## Job description I am targeting');
		lines.push(jobDescription.trim());
		lines.push('');
	}

	lines.push('## My current resume');
	lines.push(
		resumeText.trim().slice(0, MAX_PROMPT_RESUME_CHARS) || '[paste your resume text here]'
	);
	lines.push('');

	lines.push('## What I need from you');
	lines.push(
		'Return a rewritten resume, ready to paste into a document, that satisfies all of the following:'
	);
	lines.push(
		'- single-column layout with standard section headings (Summary, Experience, Education, Skills, Certifications)'
	);
	lines.push('- no tables, columns, text boxes, headers/footers, images, or graphics');
	lines.push(
		'- work the missing keywords above into real experience bullets and the skills section, using the exact terms'
	);
	lines.push('- start every experience bullet with a strong action verb');
	lines.push(
		'- add concrete, quantified achievements (numbers, percentages, dollar amounts) where I already imply them; do not fabricate metrics I did not provide'
	);
	lines.push('- keep it truthful and under two pages');
	lines.push('');
	lines.push('Return only the rewritten resume text. No commentary, no explanations.');

	return lines.join('\n');
}
