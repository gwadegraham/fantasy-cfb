// The CFP draw: which seeds can meet in which game, as a tree. Each internal
// node is a game ({ round, left, right }); each leaf is a seed ({ seed }).
// Read top to bottom (depth-first, left before right) it is also the order
// the bracket page draws the games in each round.
//
// The 12-team tree is the one the bracket page has always used (2024-2026).
//
// The 24-team tree (2027+) is PROVISIONAL. The CFP's fact sheet (9 Nov 2026)
// fixes who plays in the first two rounds — seeds 9-16 host 17-24, seeds 1-8
// host the Second Round — but had not published which first-round winner
// meets which bye seed, or how the quarterfinals pair up. This uses the
// standard seeded draw (1 meets the 16/17 winner, ..., 8 meets the 9/24
// winner; 1/8 and 4/5 meet in a quarterfinal on one side, 2/7 and 3/6 on the
// other). Only the bracket page's layout and its "best case" points search
// read it — scoring reads the stored bracket — so swap the tree here when the
// CFP publishes the real draw.
//
// Pure: no I/O.

const leaf = (seed) => ({ seed });
const game = (round, left, right) => ({ round, left, right });

function fourTeam() {
    return game('championship',
        game('semifinal', leaf(1), leaf(4)),
        game('semifinal', leaf(2), leaf(3)));
}

function twelveTeam() {
    const fr = (a, b) => game('first_round', leaf(a), leaf(b));
    const qf = (bye, a, b) => game('quarterfinal', leaf(bye), fr(a, b));
    return game('championship',
        game('semifinal', qf(1, 8, 9), qf(4, 5, 12)),
        game('semifinal', qf(2, 7, 10), qf(3, 6, 11)));
}

function twentyFourTeam() {
    const fr = (high) => game('first_round', leaf(high), leaf(33 - high));   // 9v24 ... 16v17
    const sr = (bye) => game('second_round', leaf(bye), fr(17 - bye));      // 1 v 16/17 winner ... 8 v 9/24 winner
    const qf = (a, b) => game('quarterfinal', sr(a), sr(b));
    return game('championship',
        game('semifinal', qf(1, 8), qf(4, 5)),
        game('semifinal', qf(2, 7), qf(3, 6)));
}

const TREES = { 4: fourTeam, 12: twelveTeam, 24: twentyFourTeam };

// A fresh tree for a field size (callers may annotate it). Unknown sizes get
// the 12-team tree, which is what every caller assumed before formats existed.
function treeFor(teamCount) {
    return (TREES[teamCount] || TREES[12])();
}

function seedsUnder(node) {
    if (node.seed !== undefined) return [node.seed];
    return seedsUnder(node.left).concat(seedsUnder(node.right));
}

// { round: [game nodes in draw order] }.
function nodesByRound(tree) {
    const out = {};
    (function walk(node) {
        if (node.seed !== undefined) return;
        walk(node.left);
        walk(node.right);
        (out[node.round] = out[node.round] || []).push(node);
    })(tree);
    // Post-order lists each round's games in draw order already: a game is
    // pushed after everything beneath it, and siblings left before right.
    return out;
}

// The seed leaf directly under a game, if it has one: the bye seed waiting in
// the round byes enter, or either side of a first-round game.
function directSeeds(node) {
    return [node.left, node.right].filter(n => n.seed !== undefined).map(n => n.seed);
}

const SLOT_PREFIX = {
    first_round: 'FR', second_round: 'SR', quarterfinal: 'QF',
    semifinal: 'SF', championship: 'CH'
};

module.exports = { treeFor, seedsUnder, nodesByRound, directSeeds, SLOT_PREFIX };
