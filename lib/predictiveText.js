import Gio from 'gi://Gio';

// High-confidence everyday contractions and common touch-typing typos.
const AUTOCORRECT_MAP = {
    'i': 'I',
    'im': "I'm",
    'ive': "I've",
    'id': "I'd",
    'dont': "don't",
    'doesnt': "doesn't",
    'didnt': "didn't",
    'cant': "can't",
    'wont': "won't",
    'wouldnt': "wouldn't",
    'couldnt': "couldn't",
    'shouldnt': "shouldn't",
    'isnt': "isn't",
    'arent': "aren't",
    'wasnt': "wasn't",
    'werent': "weren't",
    'havent': "haven't",
    'hasnt': "hasn't",
    'hadnt': "hadn't",
    'youre': "you're",
    'youve': "you've",
    'youll': "you'll",
    'youd': "you'd",
    'theyre': "they're",
    'theyve': "they've",
    'theyll': "they'll",
    'theyd': "they'd",
    'weve': "we've",
    'thats': "that's",
    'whats': "what's",
    'whos': "who's",
    'wheres': "where's",
    'whens': "when's",
    'hows': "how's",
    'heres': "here's",
    'theres': "there's",
    'shes': "she's",
    'yall': "y'all",
    'aint': "ain't",
    // Frequent typos
    'teh': 'the',
    'hte': 'the',
    'tje': 'the',
    'adn': 'and',
    'nad': 'and',
    'taht': 'that',
    'thta': 'that',
    'waht': 'what',
    'wiht': 'with',
    'wtih': 'with',
    'jsut': 'just',
    'yuo': 'you',
    'oyu': 'you',
    'thier': 'their',
    'becuase': 'because',
    'beacuse': 'because',
    'recieve': 'receive',
    'beleive': 'believe',
    'definately': 'definitely',
    'seperate': 'separate',
    'occured': 'occurred',
    'tommorow': 'tomorrow',
    'tomorow': 'tomorrow',
    'untill': 'until',
    'wierd': 'weird',
    'freind': 'friend',
    'woudl': 'would',
    'shoudl': 'should',
    'coudl': 'could',
    'abotu': 'about',
    'ahve': 'have',
    'hvae': 'have',
    'knwo': 'know',
    'konw': 'know',
    'thnik': 'think',
    'tihnk': 'think',
    'peopel': 'people',
    'poeple': 'people',
    'realy': 'really',
    'relly': 'really',
    'thansk': 'thanks',
    'thanx': 'thanks',
    'plesae': 'please',
    'plase': 'please',
    'sory': 'sorry',
    'mornign': 'morning',
    'tonigth': 'tonight',
    'keybaord': 'keyboard',
    'mesage': 'message',
    'emial': 'email',
};

// Everyday next-word predictions (QuickType style).
const BIGRAMS = {
    'i': ['am', 'have', 'think'],
    "i'm": ['not', 'going', 'just'],
    "i've": ['been', 'got', 'never'],
    "i'll": ['be', 'let', 'send'],
    'you': ['can', 'are', 'know'],
    "you're": ['welcome', 'right', 'going'],
    'we': ['can', 'are', 'should'],
    'they': ['are', 'have', 'will'],
    'he': ['is', 'was', 'has'],
    'she': ['is', 'was', 'has'],
    'it': ['is', 'was', 'will'],
    "it's": ['a', 'not', 'going'],
    'that': ['is', 'was', 'would'],
    "that's": ['great', 'a', 'good'],
    'this': ['is', 'was', 'looks'],
    'there': ['is', 'are', 'was'],
    'what': ['is', 'are', 'do'],
    'how': ['are', 'much', 'do'],
    'where': ['is', 'are', 'did'],
    'when': ['is', 'will', 'are'],
    'can': ['you', 'I', 'we'],
    'could': ['you', 'be', 'we'],
    'would': ['you', 'be', 'like'],
    'should': ['be', 'we', 'I'],
    'will': ['be', 'you', 'have'],
    'do': ['you', 'not', 'it'],
    "don't": ['know', 'think', 'want'],
    "can't": ['wait', 'believe', 'find'],
    "won't": ['be', 'work', 'have'],
    "didn't": ['know', 'see', 'get'],
    'are': ['you', 'we', 'they'],
    'is': ['it', 'that', 'a'],
    'was': ['a', 'just', 'not'],
    'have': ['a', 'to', 'you'],
    'want': ['to', 'a', 'some'],
    'going': ['to', 'out', 'back'],
    'need': ['to', 'a', 'some'],
    'like': ['to', 'a', 'this'],
    'thank': ['you', 'so', 'god'],
    'thanks': ['for', 'so', 'a'],
    'good': ['morning', 'night', 'idea'],
    'see': ['you', 'if', 'what'],
    'let': ['me', 'us', 'know'],
    "let's": ['go', 'do', 'see'],
    'please': ['let', 'send', 'check'],
    'sorry': ['for', 'about', 'I'],
    'sounds': ['good', 'great', 'like'],
    'looks': ['good', 'great', 'like'],
    'on': ['my', 'the', 'it'],
    'in': ['the', 'a', 'my'],
    'to': ['the', 'be', 'get'],
    'for': ['the', 'a', 'me'],
    'at': ['the', 'home', 'work'],
    'of': ['the', 'course', 'a'],
    'with': ['the', 'you', 'me'],
    'from': ['the', 'my', 'here'],
    'about': ['the', 'it', 'that'],
    'just': ['wanted', 'a', 'got'],
    'not': ['sure', 'yet', 'really'],
    'so': ['much', 'good', 'far'],
    'very': ['good', 'much', 'nice'],
    'right': ['now', 'here', 'away'],
    'my': ['way', 'phone', 'name'],
    'no': ['problem', 'worries', 'way'],
    'of course': ['I', 'we', 'it'],
    'hey': ['there', 'how', 'can'],
    'hi': ['there', 'everyone', 'how'],
    'hello': ['there', 'everyone', 'world'],
};

const SENTENCE_START_DEFAULTS = ['I', 'The', 'Thanks'];
const FALLBACK_NEXT_WORDS = ['the', 'to', 'and'];

// QWERTY neighbor map for conservative single-key typo correction.
const QWERTY_NEIGHBORS = {
    'q': 'wa', 'w': 'qeas', 'e': 'wrsd', 'r': 'etdf', 't': 'ryfg',
    'y': 'tugh', 'u': 'yihj', 'i': 'uojk', 'o': 'ipkl', 'p': 'ol',
    'a': 'qwsz', 's': 'awedxz', 'd': 'serfcx', 'f': 'drtgvc', 'g': 'ftyhbv',
    'h': 'gyujnb', 'j': 'huikmn', 'k': 'jiolm', 'l': 'kop',
    'z': 'asx', 'x': 'zsdc', 'c': 'xdfv', 'v': 'cfgb', 'b': 'vghn',
    'n': 'bhjm', 'm': 'njk',
};

/**
 * Lightweight, zero-dependency iPadOS QuickType prediction & autocorrect engine.
 */
export class PredictiveTextEngine {
    /**
     * @param {string} extensionPath Absolute path to extension root directory
     */
    constructor(extensionPath) {
        this._words = [];
        this._wordRank = new Map(); // lowercase -> rank index
        this._canonical = new Map(); // lowercase -> canonical casing
        this._prefix1 = new Map(); // 1-char prefix -> array of indices
        this._prefix2 = new Map(); // 2-char prefix -> array of indices
        this._topByLen = new Map(); // length -> array of indices (top 2500 words)
        this._userFreq = new Map(); // lowercase -> count

        this._loadDictionary(`${extensionPath}/data/words.txt`);
    }

    _loadDictionary(path) {
        try {
            const file = Gio.File.new_for_path(path);
            const [ok, bytes] = file.load_contents(null);
            if (!ok)
                return;
            const text = new TextDecoder('utf-8').decode(bytes);
            const lines = text.split('\n');
            for (let i = 0; i < lines.length; i++) {
                const w = lines[i].trim();
                if (!w)
                    continue;
                const low = w.toLowerCase();
                if (this._wordRank.has(low))
                    continue;

                const idx = this._words.length;
                this._words.push(w);
                this._wordRank.set(low, idx);
                this._canonical.set(low, w);

                const p1 = low[0];
                let list1 = this._prefix1.get(p1);
                if (!list1) {
                    list1 = [];
                    this._prefix1.set(p1, list1);
                }
                if (list1.length < 180)
                    list1.push(idx);

                if (low.length >= 2) {
                    const p2 = low.slice(0, 2);
                    let list2 = this._prefix2.get(p2);
                    if (!list2) {
                        list2 = [];
                        this._prefix2.set(p2, list2);
                    }
                    if (list2.length < 160)
                        list2.push(idx);
                }

                // Keep top 2,500 most common words indexed by length for fast typo checks.
                if (idx < 2500 && low.length >= 3 && low.length <= 12) {
                    let byLen = this._topByLen.get(low.length);
                    if (!byLen) {
                        byLen = [];
                        this._topByLen.set(low.length, byLen);
                    }
                    byLen.push(idx);
                }
            }
        } catch (e) {
            console.error('PadOSK: Failed to load dictionary:', e);
        }
    }

    getWords() {
        return this._words;
    }

    getWordRank(word) {
        const rank = this._wordRank.get(word.toLowerCase());
        return rank !== undefined ? rank : 999999;
    }

    /**
     * Estimate how likely `ch` is as the next letter after `prefix` based on
     * our frequency-ranked dictionary (0.0 .. 1.0). Used by TouchAccuracyController
     * to resolve ambiguous border/gap taps between two adjacent letter keys
     * (iOS-style dynamic hit targets).
     *
     * @param {string} prefix Current word prefix (lowercase or mixed)
     * @param {string} ch Candidate single letter
     * @returns {number}
     */
    getNextCharScore(prefix, ch) {
        if (!ch || ch.length !== 1)
            return 0;
        const c = ch.toLowerCase();
        if (c < 'a' || c > 'z')
            return 0;

        const lowPrefix = (prefix ?? '').toLowerCase();
        const candidate = lowPrefix + c;

        if (candidate.length === 1) {
            const list = this._prefix1.get(c);
            if (!list || list.length === 0)
                return 0;
            return Math.min(1.0, list.length / 180) * 0.5;
        }

        const bucket = this._prefix2.get(candidate.slice(0, 2));
        if (!bucket || bucket.length === 0)
            return 0;

        let bestScore = 0;
        const scan = Math.min(bucket.length, 160);
        for (let i = 0; i < scan; i++) {
            const idx = bucket[i];
            const w = this._words[idx].toLowerCase();
            if (w.startsWith(candidate)) {
                // Higher frequency (smaller idx) -> stronger boost (0.25 .. 1.0)
                const score = 1.0 / (1.0 + Math.log10(idx + 10) * 0.65);
                if (score > bestScore)
                    bestScore = score;
                break;
            }
        }
        return bestScore;
    }

    hasWord(word) {
        return this._wordRank.has(word.toLowerCase());
    }

    /**
     * Record a committed word so repeated vocabulary rises in suggestions.
     *
     * @param {string} word
     */
    learnWord(word) {
        if (!word || word.length < 2 || word.length > 24)
            return;
        if (!/^[A-Za-z][A-Za-z']*$/.test(word))
            return;
        const low = word.toLowerCase();
        const count = (this._userFreq.get(low) ?? 0) + 1;
        this._userFreq.set(low, count);

        // If user repeatedly types a custom word, add it to the runtime index.
        if (count >= 2 && !this._wordRank.has(low) && this._words.length < 20000) {
            const idx = this._words.length;
            this._words.push(word);
            this._wordRank.set(low, idx);
            this._canonical.set(low, word);
            if (low.length >= 2) {
                const p2 = low.slice(0, 2);
                const list2 = this._prefix2.get(p2) ?? [];
                list2.unshift(idx);
                this._prefix2.set(p2, list2);
            }
        }
    }

    /**
     * Match capitalization pattern of `typed` onto `candidate`.
     *
     * @param {string} typed
     * @param {string} candidate
     * @returns {string}
     */
    matchCase(typed, candidate) {
        if (!typed || !candidate)
            return candidate;
        // Preserve canonical "I" / "I'm" / "I've" etc.
        if (candidate === 'I' || candidate.startsWith("I'")) {
            if (typed.length > 1 && typed === typed.toUpperCase() && /[A-Z]/.test(typed))
                return candidate.toUpperCase();
            return candidate;
        }
        if (typed.length > 1 && typed === typed.toUpperCase() && /[A-Z]/.test(typed))
            return candidate.toUpperCase();
        if (typed[0] === typed[0].toUpperCase() && typed[0] !== typed[0].toLowerCase())
            return candidate[0].toUpperCase() + candidate.slice(1);
        return candidate;
    }

    /**
     * Find a high-confidence autocorrection for `word` when Space/punctuation
     * is pressed, or return null if the word should stay as typed.
     *
     * @param {string} word
     * @returns {string|null}
     */
    getAutoCorrection(word) {
        if (!word || word.length > 18)
            return null;
        if (!/^[A-Za-z]+$/.test(word))
            return null;

        const low = word.toLowerCase();

        // 1. Direct high-confidence contraction / typo table
        const direct = AUTOCORRECT_MAP[low];
        if (direct) {
            const cased = this.matchCase(word, direct);
            return cased !== word ? cased : null;
        }

        // Don't touch words already in dictionary or very short words
        if (this._wordRank.has(low) || low.length < 3)
            return null;

        // Don't autocorrect ALL-CAPS acronyms (e.g. "GNOME", "GTK", "SSH")
        if (word === word.toUpperCase())
            return null;

        // 2. Conservative 1-edit check against top 2,500 everyday words:
        //    - Adjacent transposition (e.g. "from" vs "form" is avoided because both are words)
        //    - Single adjacent-QWERTY-key substitution
        const match = this._findCloseTypoMatch(low);
        if (!match)
            return null;

        const cased = this.matchCase(word, match);
        return cased !== word ? cased : null;
    }

    _findCloseTypoMatch(low) {
        const len = low.length;
        const candidates = this._topByLen.get(len);
        if (!candidates)
            return null;

        let bestWord = null;
        let bestScore = Infinity;

        for (let i = 0; i < candidates.length; i++) {
            const idx = candidates[i];
            const w = this._words[idx];
            const wl = w.toLowerCase();
            if (wl.includes("'"))
                continue;

            let diffs = 0;
            let diffPos1 = -1;
            let diffPos2 = -1;

            for (let j = 0; j < len; j++) {
                if (low[j] !== wl[j]) {
                    diffs++;
                    if (diffs === 1)
                        diffPos1 = j;
                    else if (diffs === 2)
                        diffPos2 = j;
                    else
                        break;
                }
            }

            if (diffs === 1) {
                // Must be an adjacent QWERTY key to avoid wrong corrections
                const neighbors = QWERTY_NEIGHBORS[low[diffPos1]] ?? '';
                if (neighbors.includes(wl[diffPos1])) {
                    const score = idx;
                    if (score < bestScore) {
                        bestScore = score;
                        bestWord = w;
                    }
                }
            } else if (diffs === 2 &&
                diffPos2 === diffPos1 + 1 &&
                low[diffPos1] === wl[diffPos2] &&
                low[diffPos2] === wl[diffPos1]) {
                // Adjacent character transposition
                const score = idx * 0.8;
                if (score < bestScore) {
                    bestScore = score;
                    bestWord = w;
                }
            }
        }

        // Also check single missing apostrophe (e.g. "dont" already in map, catches others)
        if (!bestWord && len >= 4) {
            const plus1 = this._topByLen.get(len + 1);
            if (plus1) {
                for (let i = 0; i < plus1.length; i++) {
                    const w = this._words[plus1[i]];
                    if (w.includes("'") && w.replace(/'/g, '').toLowerCase() === low)
                        return w;
                }
            }
        }

        return bestWord;
    }

    /**
     * Compute up to 3 QuickType bar suggestions for the current typing state.
     *
     * @param {string} currentWord Current partial word before cursor (may be '')
     * @param {string} prevWord Previous completed word before space (may be '')
     * @param {boolean} isSentenceStart Whether cursor is at sentence start
     * @returns {Array<{text: string, display: string, isAutocorrect: boolean, isLiteral: boolean}>}
     */
    getSuggestions(currentWord, prevWord, isSentenceStart = false) {
        // Case A: Between words -> next-word predictions
        if (!currentWord) {
            let picks;
            const prevLow = (prevWord ?? '').toLowerCase();
            if (isSentenceStart || !prevLow) {
                picks = SENTENCE_START_DEFAULTS;
            } else {
                picks = BIGRAMS[prevLow] ?? FALLBACK_NEXT_WORDS;
            }
            return picks.slice(0, 3).map(w => ({
                text: isSentenceStart ? (w[0].toUpperCase() + w.slice(1)) : w,
                display: isSentenceStart ? (w[0].toUpperCase() + w.slice(1)) : w,
                isAutocorrect: false,
                isLiteral: false,
            }));
        }

        // Skip non-alphabetic tokens (URLs, numbers, paths)
        if (!/^[A-Za-z'][A-Za-z']*$/.test(currentWord))
            return [];

        const low = currentWord.toLowerCase();
        const results = [];
        const used = new Set();

        const pushCandidate = (word, {isAutocorrect = false, isLiteral = false} = {}) => {
            const key = word.toLowerCase();
            if (used.has(key))
                return false;
            used.add(key);
            results.push({
                text: word,
                display: isLiteral ? `“${word}”` : word,
                isAutocorrect,
                isLiteral,
            });
            return true;
        };

        // Check if there is an autocorrection ready for this word
        const autoCorr = this.getAutoCorrection(currentWord);

        // Gather prefix completions ranked by dictionary frequency + user boost
        const completions = this._getPrefixCompletions(low, 6);

        if (autoCorr) {
            // iPadOS layout: [ "typed" | AutoCorrect (highlighted) | Completion ]
            pushCandidate(currentWord, {isLiteral: true});
            pushCandidate(autoCorr, {isAutocorrect: true});
            for (const c of completions) {
                if (results.length >= 3)
                    break;
                pushCandidate(this.matchCase(currentWord, c));
            }
        } else {
            // Exact word or prefix completions
            const exactCanonical = this._canonical.get(low);
            if (exactCanonical) {
                const cased = this.matchCase(currentWord, exactCanonical);
                // Put exact word first or second with top completions
                pushCandidate(cased);
            } else if (currentWord.length >= 2) {
                pushCandidate(currentWord, {isLiteral: true});
            }

            for (const c of completions) {
                if (results.length >= 3)
                    break;
                pushCandidate(this.matchCase(currentWord, c));
            }
        }

        return results.slice(0, 3);
    }

    _getPrefixCompletions(low, limit) {
        const pool = low.length >= 2
            ? this._prefix2.get(low.slice(0, 2))
            : this._prefix1.get(low[0]);

        if (!pool)
            return [];

        const scored = [];
        for (let i = 0; i < pool.length; i++) {
            const idx = pool[i];
            const w = this._words[idx];
            const wl = w.toLowerCase();
            if (!wl.startsWith(low))
                continue;
            const userBoost = (this._userFreq.get(wl) ?? 0) * 180;
            // Slightly prefer exact length + 1..4 over super long words
            const lenPenalty = Math.max(0, wl.length - low.length - 5) * 40;
            scored.push({w, score: idx - userBoost + lenPenalty});
        }

        scored.sort((a, b) => a.score - b.score);
        return scored.slice(0, limit).map(s => s.w);
    }
}
