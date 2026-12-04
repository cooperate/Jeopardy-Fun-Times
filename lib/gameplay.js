'use strict';

/**
 * Pure gameplay rules (no sockets, no timers) so they can be unit tested.
 */

/** How long the server keeps collecting buzzes after the first one arrives. */
const BUZZ_WINDOW_MS = 250;
/**
 * Most network delay a phone is credited for. A reported reaction time is never
 * allowed to be more than this much faster than what the server itself saw, so a
 * tampered client cannot claim an impossible 0 ms buzz.
 */
const LATENCY_BUDGET_MS = 600;
/** Real Jeopardy locks out an early buzz for a quarter second. */
const EARLY_BUZZ_LOCKOUT_MS = 250;
/** Everyone-answers: the fastest correct answer earns this share of the clue value on top. */
const FASTEST_BONUS_FRACTION = 0.5;
const DISPUTE_VOTE_SECONDS = 15;
const MAX_TIEBREAKER_CLUES = 3;

/**
 * Reaction time the server trusts: the phone's own measurement, clamped to what
 * the server observed (it can't be slower than the round trip, or faster than the
 * round trip minus the latency budget).
 */
function effectiveReactionMs(reportedMs, serverElapsedMs, latencyBudgetMs) {
	var budget = latencyBudgetMs == null ? LATENCY_BUDGET_MS : latencyBudgetMs;
	var elapsed = Math.max(0, Number(serverElapsedMs) || 0);
	var reported = Number(reportedMs);
	if (!Number.isFinite(reported)) {
		return elapsed;
	}
	var floor = Math.max(0, elapsed - budget);
	return Math.round(Math.min(elapsed, Math.max(floor, reported)));
}

/** Fastest reaction wins; equal reactions go to whoever reached the server first. */
function pickBuzzWinner(entries) {
	if (!Array.isArray(entries) || !entries.length) {
		return null;
	}
	var sorted = entries.slice().sort(function (a, b) {
		if (a.reactionMs !== b.reactionMs) {
			return a.reactionMs - b.reactionMs;
		}
		return a.arrivedAt - b.arrivedAt;
	});
	return {
		winner: sorted[0],
		marginMs: sorted.length > 1 ? sorted[1].reactionMs - sorted[0].reactionMs : null,
		ranked: sorted,
	};
}

/**
 * Score an everyone-answers clue.
 * @param {Array<{playerName:string, answered:boolean, correct:boolean, elapsedMs:number}>} entries
 * @param {number} value clue value
 * @param {{scoring?: boolean}} [opts] scoring=false for a tiebreaker (no money changes)
 * @returns {{results: Array, fastestPlayerName: string|null, bonus: number}}
 */
function scoreEveryoneAnswers(entries, value, opts) {
	var scoring = !opts || opts.scoring !== false;
	var clueValue = Math.max(0, parseInt(value, 10) || 0);
	var bonus = scoring ? Math.round(clueValue * FASTEST_BONUS_FRACTION) : 0;
	var fastest = null;
	(entries || []).forEach(function (entry) {
		if (entry.answered && entry.correct) {
			if (!fastest || entry.elapsedMs < fastest.elapsedMs) {
				fastest = entry;
			}
		}
	});
	var results = (entries || []).map(function (entry) {
		var isFastest = !!fastest && entry === fastest;
		var delta = 0;
		if (scoring && entry.answered && entry.correct) {
			delta = clueValue + (isFastest ? bonus : 0);
		}
		return Object.assign({}, entry, { fastest: isFastest, delta: delta });
	});
	return {
		results: results,
		fastestPlayerName: fastest ? fastest.playerName : null,
		bonus: bonus,
	};
}

/** A disputed ruling is overturned only by a strict majority of the votes cast. */
function tallyDisputeVotes(votes) {
	var accept = 0;
	var reject = 0;
	Object.keys(votes || {}).forEach(function (voter) {
		if (votes[voter] === true) {
			accept++;
		} else if (votes[voter] === false) {
			reject++;
		}
	});
	return { accept: accept, reject: reject, overturned: accept > reject };
}

function createPlayerStats() {
	return {
		correct: 0,
		wrong: 0,
		buzzes: 0,
		reactionTotalMs: 0,
		knewIt: 0,
		coryat: 0,
		categories: {},
	};
}

/**
 * Record one ruling.
 * Coryat score = what you'd have without wagering: Daily Doubles count at the
 * clue's face value when right and zero when wrong; Final Jeopardy is ignored.
 */
function recordRuling(stats, opts) {
	if (!stats || !opts) {
		return;
	}
	var value = Math.max(0, parseInt(opts.value, 10) || 0);
	if (opts.correct) {
		stats.correct++;
		stats.coryat += value;
		var cat = String(opts.category || '').trim();
		if (cat) {
			var c = stats.categories[cat] || { correct: 0, value: 0 };
			c.correct++;
			c.value += value;
			stats.categories[cat] = c;
		}
	} else {
		stats.wrong++;
		if (opts.penalized && !opts.dailyDouble) {
			stats.coryat -= value;
		}
	}
}

/** Undo a wrong ruling that a dispute overturned, and record it as correct instead. */
function overturnRuling(stats, opts) {
	if (!stats || !opts) {
		return;
	}
	var value = Math.max(0, parseInt(opts.value, 10) || 0);
	if (stats.wrong > 0) {
		stats.wrong--;
	}
	if (opts.penalized && !opts.dailyDouble) {
		stats.coryat += value;
	}
	recordRuling(stats, {
		correct: true,
		value: value,
		category: opts.category,
	});
}

function recordBuzz(stats, reactionMs) {
	if (!stats) {
		return;
	}
	var ms = Number(reactionMs);
	if (!Number.isFinite(ms) || ms < 0) {
		return;
	}
	stats.buzzes++;
	stats.reactionTotalMs += ms;
}

function bestCategory(categories) {
	var best = null;
	Object.keys(categories || {}).forEach(function (name) {
		var c = categories[name];
		if (
			!best ||
			c.correct > best.correct ||
			(c.correct === best.correct && c.value > best.value)
		) {
			best = { name: name, correct: c.correct, value: c.value };
		}
	});
	return best;
}

/**
 * @param {Object<string, object>} statsByPlayer
 * @param {Array<{name:string, score:number}>} scores final scores, any order
 */
function summarizeStats(statsByPlayer, scores) {
	return (scores || [])
		.map(function (entry) {
			var s = (statsByPlayer && statsByPlayer[entry.name]) || createPlayerStats();
			var attempts = s.correct + s.wrong;
			var best = bestCategory(s.categories);
			return {
				name: entry.name,
				score: parseInt(entry.score, 10) || 0,
				correct: s.correct,
				wrong: s.wrong,
				accuracy: attempts ? Math.round((s.correct / attempts) * 100) : null,
				buzzes: s.buzzes,
				avgBuzzMs: s.buzzes ? Math.round(s.reactionTotalMs / s.buzzes) : null,
				knewIt: s.knewIt,
				coryat: s.coryat,
				bestCategory: best ? best.name : null,
			};
		})
		.sort(function (a, b) {
			return b.score - a.score;
		});
}

/** Next picker in join order after the current one (wraps around). */
function nextPickerInRotation(joinOrder, currentName, playersByName) {
	var order = (joinOrder || []).filter(function (name) {
		return !!(playersByName && playersByName[name]);
	});
	if (!order.length) {
		return null;
	}
	var idx = order.indexOf(currentName);
	return order[(idx + 1) % order.length];
}

/**
 * Pick an unplayed clue for a tiebreaker: Double Jeopardy first, then Jeopardy,
 * skipping Daily Doubles when possible.
 */
function findTiebreakerClueId(questions, playedIds, randomFn) {
	var rand = typeof randomFn === 'function' ? randomFn : Math.random;
	var played = playedIds instanceof Set ? playedIds : new Set(playedIds || []);
	function candidates(prefix, allowDailyDouble) {
		return Object.keys(questions || {}).filter(function (id) {
			var q = questions[id];
			return (
				id.indexOf(prefix) === 0 &&
				!played.has(id) &&
				q &&
				(allowDailyDouble || !q._dailyDouble)
			);
		});
	}
	var pools = [
		candidates('DJ_', false),
		candidates('J_', false),
		candidates('DJ_', true),
		candidates('J_', true),
	];
	for (var i = 0; i < pools.length; i++) {
		if (pools[i].length) {
			return pools[i][Math.floor(rand() * pools[i].length)];
		}
	}
	return null;
}

module.exports = {
	BUZZ_WINDOW_MS,
	LATENCY_BUDGET_MS,
	EARLY_BUZZ_LOCKOUT_MS,
	FASTEST_BONUS_FRACTION,
	DISPUTE_VOTE_SECONDS,
	MAX_TIEBREAKER_CLUES,
	effectiveReactionMs,
	pickBuzzWinner,
	scoreEveryoneAnswers,
	tallyDisputeVotes,
	createPlayerStats,
	recordRuling,
	overturnRuling,
	recordBuzz,
	bestCategory,
	summarizeStats,
	nextPickerInRotation,
	findTiebreakerClueId,
};
