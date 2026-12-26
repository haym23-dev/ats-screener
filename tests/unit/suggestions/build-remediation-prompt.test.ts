import { describe, expect, it } from 'vitest';
import { buildRemediationPrompt } from '../../../src/lib/engine/suggestions/build-remediation-prompt';
import type { ScoreResult, StructuredSuggestion } from '../../../src/lib/engine/scorer/types';

function structured(
	summary: string,
	impact: StructuredSuggestion['impact'],
	details: string[] = [],
	platforms: string[] = []
): StructuredSuggestion {
	return { summary, details, impact, platforms };
}

function result(
	overrides: Partial<ScoreResult> & { system?: string; overallScore?: number } = {}
): ScoreResult {
	return {
		system: 'TestATS',
		vendor: 'Test',
		overallScore: 60,
		passesFilter: true,
		breakdown: {
			formatting: { score: 0, issues: [], details: [] },
			keywordMatch: { score: 0, matched: [], missing: [], synonymMatched: [] },
			sections: { score: 0, present: [], missing: [] },
			experience: {
				score: 0,
				quantifiedBullets: 0,
				totalBullets: 0,
				actionVerbCount: 0,
				highlights: []
			},
			education: { score: 0, notes: [] }
		},
		suggestions: [],
		...overrides
	};
}

describe('buildRemediationPrompt: structure', () => {
	it('includes the core sections when data is present', () => {
		const prompt = buildRemediationPrompt({
			resumeText: 'Jane Doe\nSoftware Engineer',
			jobDescription: 'Senior React Engineer',
			results: [
				result({
					system: 'Workday',
					overallScore: 72,
					breakdown: {
						...result().breakdown,
						keywordMatch: {
							score: 40,
							matched: [],
							missing: ['React.js', 'TypeScript'],
							synonymMatched: []
						}
					},
					suggestions: [
						structured('Quantify your impact', 'critical', ['Change X to Y'], ['Workday'])
					]
				})
			]
		});

		expect(prompt).toContain('## What the ATS scan found');
		expect(prompt).toContain('## Missing keywords to work in naturally');
		expect(prompt).toContain('## Specific fixes');
		expect(prompt).toContain('## Job description I am targeting');
		expect(prompt).toContain('## My current resume');
		expect(prompt).toContain('## What I need from you');
		expect(prompt).toContain('Jane Doe');
		expect(prompt).toContain('Senior React Engineer');
		expect(prompt).toContain('React.js');
		expect(prompt).toContain('Quantify your impact');
	});
});

describe('buildRemediationPrompt: average + weakest platforms', () => {
	it('computes the average and ranks the 3 weakest platforms first', () => {
		const prompt = buildRemediationPrompt({
			resumeText: 'resume',
			results: [
				result({ system: 'Taleo', overallScore: 30 }),
				result({ system: 'Workday', overallScore: 50 }),
				result({ system: 'iCIMS', overallScore: 60 }),
				result({ system: 'Lever', overallScore: 90 }),
				result({ system: 'Greenhouse', overallScore: 80 }),
				result({ system: 'SuccessFactors', overallScore: 70 })
			]
		});

		// (30+50+60+90+80+70)/6 = 63.33 -> 63
		expect(prompt).toContain('Average score: 63/100 across 6 systems');
		expect(prompt).toContain('Taleo: 30/100');
		expect(prompt).toContain('Workday: 50/100');
		expect(prompt).toContain('iCIMS: 60/100');
		// the strongest platform must not leak into the weakest-first list
		expect(prompt).not.toContain('Lever: 90/100');
	});
});

describe('buildRemediationPrompt: fixes', () => {
	it('dedupes suggestions across platforms and orders by impact', () => {
		const prompt = buildRemediationPrompt({
			resumeText: 'resume',
			results: [
				result({
					system: 'A',
					suggestions: [
						structured('Low priority item', 'low'),
						structured('Critical item', 'critical')
					]
				}),
				result({
					system: 'B',
					suggestions: [structured('critical ITEM', 'critical')] // dup of "Critical item"
				})
			]
		});

		const criticalIndex = prompt.indexOf('Critical item');
		const lowIndex = prompt.indexOf('Low priority item');
		expect(criticalIndex).toBeGreaterThan(-1);
		expect(criticalIndex).toBeLessThan(lowIndex);
		// dedupe: only one occurrence of the critical summary line
		expect(prompt.match(/1\. \[critical\] Critical item/g)?.length ?? 0).toBe(1);
	});

	it('skips plain-string suggestions', () => {
		const prompt = buildRemediationPrompt({
			resumeText: 'resume',
			results: [result({ suggestions: ['plain string suggestion'] })]
		});
		expect(prompt).not.toContain('plain string suggestion');
	});
});

describe('buildRemediationPrompt: missing keywords', () => {
	it('dedupes case-insensitively and drops empty entries', () => {
		const prompt = buildRemediationPrompt({
			resumeText: 'resume',
			results: [
				result({
					breakdown: {
						...result().breakdown,
						keywordMatch: {
							score: 0,
							matched: [],
							missing: ['AWS', '  ', 'Docker'],
							synonymMatched: []
						}
					}
				}),
				result({
					breakdown: {
						...result().breakdown,
						keywordMatch: { score: 0, matched: [], missing: ['aws'], synonymMatched: [] }
					}
				})
			]
		});

		const line = prompt.split('\n').find((l) => l.includes('AWS,') || l === 'AWS, Docker');
		expect(line).toBe('AWS, Docker');
	});
});

describe('buildRemediationPrompt: graceful degradation', () => {
	it('uses a placeholder when resume text is missing', () => {
		const prompt = buildRemediationPrompt({ resumeText: '', results: [result()] });
		expect(prompt).toContain('[paste your resume text here]');
	});

	it('omits the job description section when none is provided', () => {
		const prompt = buildRemediationPrompt({ resumeText: 'resume', results: [result()] });
		expect(prompt).not.toContain('## Job description I am targeting');
	});

	it('handles empty results without throwing', () => {
		const prompt = buildRemediationPrompt({ resumeText: 'resume', results: [] });
		expect(prompt).toContain('Average score: 0/100 across 0 systems');
		expect(prompt).not.toContain('## Missing keywords');
		expect(prompt).not.toContain('## Specific fixes');
	});
});
