'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('../lib/gameplay');

test('reaction time is clamped to what the server observed', function () {
	// Honest phone: 300 ms reaction, server saw 420 ms including network.
	assert.equal(g.effectiveReactionMs(300, 420), 300);
	// Claimed faster than the latency budget allows: floored.
	assert.equal(g.effectiveReactionMs(0, 900, 600), 300);
	// Claimed slower than the server saw: capped at the server's view.
	assert.equal(g.effectiveReactionMs(5000, 420), 420);
	// Missing / garbage report falls back to server time.
	assert.equal(g.effectiveReactionMs(undefined, 420), 420);
	assert.equal(g.effectiveReactionMs('abc', 420), 420);
});

test('fastest reaction wins the buzz even if it arrived later', function () {
	var result = g.pickBuzzWinner([
		{ playerName: 'NEAR ROUTER', reactionMs: 380, arrivedAt: 1000 },
		{ playerName: 'BAD WIFI', reactionMs: 250, arrivedAt: 1180 },
	]);
	assert.equal(result.winner.playerName, 'BAD WIFI');
	assert.equal(result.marginMs, 130);
});

test('equal reactions go to the earlier arrival', function () {
	var result = g.pickBuzzWinner([
		{ playerName: 'B', reactionMs: 300, arrivedAt: 20 },
		{ playerName: 'A', reactionMs: 300, arrivedAt: 10 },
	]);
	assert.equal(result.winner.playerName, 'A');
	assert.equal(g.pickBuzzWinner([]), null);
});

test('everyone-answers scoring: correct earns value, fastest correct earns a bonus, wrong costs nothing', function () {
	var scored = g.scoreEveryoneAnswers(
		[
			{ playerName: 'A', answered: true, correct: true, elapsedMs: 5000 },
			{ playerName: 'B', answered: true, correct: true, elapsedMs: 3000 },
			{ playerName: 'C', answered: true, correct: false, elapsedMs: 1000 },
			{ playerName: 'D', answered: false, correct: false, elapsedMs: 0 },
		],
		400
	);
	var byName = {};
	scored.results.forEach(function (r) {
		byName[r.playerName] = r;
	});
	assert.equal(scored.fastestPlayerName, 'B');
	assert.equal(byName.B.delta, 600);
	assert.equal(byName.A.delta, 400);
	assert.equal(byName.C.delta, 0);
	assert.equal(byName.D.delta, 0);
});

test('tiebreaker scoring changes no money but still finds the fastest correct', function () {
	var scored = g.scoreEveryoneAnswers(
		[
			{ playerName: 'A', answered: true, correct: true, elapsedMs: 4000 },
			{ playerName: 'B', answered: true, correct: true, elapsedMs: 2000 },
		],
		2000,
		{ scoring: false }
	);
	assert.equal(scored.fastestPlayerName, 'B');
	assert.ok(scored.results.every(function (r) { return r.delta === 0; }));
});

test('dispute votes need a strict majority to overturn', function () {
	assert.equal(g.tallyDisputeVotes({ A: true, B: false }).overturned, false);
	assert.equal(g.tallyDisputeVotes({ A: true, B: true, C: false }).overturned, true);
	assert.equal(g.tallyDisputeVotes({}).overturned, false);
});

test('coryat ignores wagers and overturned disputes restore the deduction', function () {
	var s = g.createPlayerStats();
	g.recordRuling(s, { correct: true, value: 400, category: 'RIVERS' });
	g.recordRuling(s, { correct: false, value: 200, penalized: true });
	g.recordRuling(s, { correct: false, value: 1000, penalized: true, dailyDouble: true });
	assert.equal(s.coryat, 200);
	assert.equal(s.wrong, 2);
	g.overturnRuling(s, { value: 200, penalized: true, category: 'RIVERS' });
	assert.equal(s.coryat, 600);
	assert.equal(s.correct, 2);
	assert.equal(s.wrong, 1);
	assert.equal(g.bestCategory(s.categories).name, 'RIVERS');
});

test('stats summary averages buzz speed and sorts by score', function () {
	var stats = { A: g.createPlayerStats(), B: g.createPlayerStats() };
	g.recordBuzz(stats.A, 200);
	g.recordBuzz(stats.A, 400);
	g.recordRuling(stats.B, { correct: true, value: 800, category: 'OPERA' });
	var summary = g.summarizeStats(stats, [
		{ name: 'A', score: 100 },
		{ name: 'B', score: 900 },
	]);
	assert.equal(summary[0].name, 'B');
	assert.equal(summary[0].accuracy, 100);
	assert.equal(summary[0].bestCategory, 'OPERA');
	assert.equal(summary[1].avgBuzzMs, 300);
	assert.equal(summary[1].accuracy, null);
});

test('board control rotates through players in join order', function () {
	var players = { A: {}, B: {}, C: {} };
	assert.equal(g.nextPickerInRotation(['A', 'B', 'C'], 'A', players), 'B');
	assert.equal(g.nextPickerInRotation(['A', 'B', 'C'], 'C', players), 'A');
	assert.equal(g.nextPickerInRotation(['A', 'GONE', 'C'], 'A', players), 'C');
	assert.equal(g.nextPickerInRotation(['A', 'B'], 'UNKNOWN', players), 'A');
});

test('tiebreaker clue prefers unplayed Double Jeopardy clues that are not Daily Doubles', function () {
	var questions = {
		J_0_0: { _dailyDouble: false },
		DJ_0_0: { _dailyDouble: true },
		DJ_1_0: { _dailyDouble: false },
		DJ_2_0: { _dailyDouble: false },
	};
	assert.equal(g.findTiebreakerClueId(questions, ['DJ_2_0'], function () { return 0; }), 'DJ_1_0');
	assert.equal(g.findTiebreakerClueId(questions, ['DJ_1_0', 'DJ_2_0']), 'J_0_0');
	assert.equal(
		g.findTiebreakerClueId(questions, ['DJ_1_0', 'DJ_2_0', 'J_0_0']),
		'DJ_0_0'
	);
	assert.equal(g.findTiebreakerClueId({}, []), null);
});
