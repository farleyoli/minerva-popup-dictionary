/**
 * DeepSeek API client used by the background page to generate example
 * phrases for AI cards. The API key is stored in chrome.storage.local and is
 * only ever read here, so it never reaches content scripts or web pages.
 * Daily token usage is tracked in chrome.storage.local and compared against
 * a user-configurable limit.
 */
const DEEPSEEK_API_URL = "https://api.deepseek.com/chat/completions";
const DEEPSEEK_CHAT_MODEL = "deepseek-chat";
const DEEPSEEK_API_KEY_STORAGE_KEY = "deepseekApiKey";
const DEEPSEEK_DAILY_TOKEN_LIMIT_KEY = "deepseekDailyTokenLimit";
const DEEPSEEK_USAGE_STORAGE_KEY = "deepseekUsage";
// Roughly 50 generated phrases at ~600 tokens each.
const DEFAULT_DAILY_TOKEN_LIMIT = 30000;
const DEEPSEEK_TIMEOUT_MS = 30000;
const DEEPSEEK_SYSTEM_PROMPT =
    "You write example passages for English vocabulary learners. Given a " +
    "word, its definition, and the context where it appeared, you write a " +
    "short GRE-style passage that uses the word in the same sense as that " +
    "context.";
const DEEPSEEK_JAPANESE_SYSTEM_PROMPT =
    "You give short Japanese translations of English words for learners of " +
    "English. You reply with 1 to 3 Japanese words only.";

/**
 * Builds an Error carrying a machine-readable reason so callers can tell a
 * spent daily budget apart from other failures.
 * @param {string} message Human-readable error message.
 * @param {string} reason "config", "limit", or "api".
 * @return {Error} Error with a reason property.
 */
function createDeepSeekError(message, reason) {
    const error = new Error(message);
    error.reason = reason;
    return error;
}

/**
 * @return {string} Today's local date in ISO-8601 calendar-date form.
 */
function getUsageDate() {
    const date = new Date();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return date.getFullYear() + "-" + month + "-" + day;
}

/**
 * Reads the configured DeepSeek API key.
 * @return {Promise<string>} The trimmed key, or "" when unset.
 */
function getDeepSeekApiKey() {
    return new Promise((resolve) => {
        chrome.storage.local.get({[DEEPSEEK_API_KEY_STORAGE_KEY]: ""}, (items) => {
            resolve(String(items[DEEPSEEK_API_KEY_STORAGE_KEY] || "").trim());
        });
    });
}

/**
 * Reads the configured daily token limit. A limit of 0 disables the limit.
 * @return {Promise<number>} Non-negative token limit.
 */
function getDeepSeekDailyTokenLimit() {
    return new Promise((resolve) => {
        chrome.storage.sync.get(
            {[DEEPSEEK_DAILY_TOKEN_LIMIT_KEY]: DEFAULT_DAILY_TOKEN_LIMIT},
            (items) => {
                const limit = Number(items[DEEPSEEK_DAILY_TOKEN_LIMIT_KEY]);
                resolve(Number.isInteger(limit) && limit >= 0 ? limit : DEFAULT_DAILY_TOKEN_LIMIT);
            }
        );
    });
}

/**
 * Reads the tokens spent today, resetting to zero when the stored usage is
 * from an earlier day.
 * @return {Promise<Object>} {date, tokens} for the current day.
 */
function getDeepSeekUsage() {
    return new Promise((resolve) => {
        chrome.storage.local.get(
            {[DEEPSEEK_USAGE_STORAGE_KEY]: {date: "", tokens: 0}},
            (items) => {
                const stored = items[DEEPSEEK_USAGE_STORAGE_KEY] || {};
                const today = getUsageDate();
                const tokens = stored.date === today && typeof stored.tokens === "number"
                    ? stored.tokens
                    : 0;
                resolve({date: today, tokens: tokens});
            }
        );
    });
}

/**
 * Adds to today's token usage, discarding usage recorded on earlier days.
 * @param {number} tokens Tokens spent by the latest request.
 * @return {Promise} Resolving once the usage has been stored.
 */
async function recordDeepSeekUsage(tokens) {
    const usage = await getDeepSeekUsage();
    const updated = {
        date: usage.date,
        tokens: usage.tokens + Math.max(0, Number(tokens) || 0)
    };
    await new Promise((resolve) => {
        chrome.storage.local.set({[DEEPSEEK_USAGE_STORAGE_KEY]: updated}, resolve);
    });
}

/**
 * Approximates the token count of a string when the API omits usage data.
 * @param {string} text Text to estimate.
 * @return {number} Estimated token count.
 */
function estimateTokens(text) {
    return Math.ceil(String(text).length / 4);
}

/**
 * Builds the prompt lines describing which sense of the word to use. The
 * definition lists every dictionary sense, so the context has to pick one.
 * @param {string} definitionText Plain-text definition of the word.
 * @param {string} context Text using the word in the intended sense, or "".
 * @return {Array<string>} Prompt lines.
 */
function buildSenseLines(definitionText, context) {
    if (!context) {
        return ["Definition: " + definitionText];
    }
    return [
        "Definition (may list several senses): " + definitionText,
        "Original context: " + context,
        "",
        "First decide silently which single sense the word (or an inflected " +
            "form of it) has in the original context. Use only that sense and " +
            "ignore all the others, even if they are listed first or are more " +
            "common."
    ];
}

/**
 * Builds the chat messages sent to DeepSeek.
 * @param {string} word Word being studied.
 * @param {string} definitionText Plain-text definition of the word.
 * @param {string} originalPhrase Context from the page where the word appeared.
 * @return {Array<Object>} Chat messages.
 */
function buildDeepSeekMessages(word, definitionText, originalPhrase) {
    const lines = [
        "Target word: " + word,
        ...buildSenseLines(definitionText, originalPhrase)
    ];
    lines.push(
        "",
        "Write a passage of 2 to 3 sentences for a vocabulary learner.",
        "Requirements:",
        "- Every sentence must be grammatically correct. Inflect the target word whenever the grammar requires it: for the target word \"tether\", write \"stay tethered to\", never \"stay tether to\".",
        "- Only tense, number, and similar inflections are allowed: do not replace the target word with a synonym or a derived word. If the target word is itself an inflected form, keep it as written and build the sentence around it.",
        "- Use the target word at least once.",
        originalPhrase
            ? "- Every use of the target word must have the same meaning and part of speech as in the original context."
            : "- Use the target word in a single sense from the definition.",
        "- Make the passage easier to study than a newspaper article, and do not copy the original context.",
        "- Use clear, textbook-style vocabulary and avoid other rare words.",
        "- Write the passage as plain text only: no quotes, titles, bullet points, or cloze markup.",
        "- Before answering, reread the passage and fix any sentence where the form of the target word is ungrammatical.",
        "",
        "Senses in the definition are numbered in square brackets. Reply in exactly this format:",
        "Sense: <number of the one sense used in the passage, choosing the most specific match, or 0 if none matches>",
        "<the passage>"
    );
    return [
        {role: "system", content: DEEPSEEK_SYSTEM_PROMPT},
        {role: "user", content: lines.join("\n")}
    ];
}

/**
 * Splits a passage reply into the reported sense number and the passage. The
 * sense line is removed even when unusable, so it never ends up on a card.
 * @param {string} reply Reply to the messages from buildDeepSeekMessages.
 * @return {Object} {passage, sense}, where sense is 0 when not reported.
 */
function parsePassageReply(reply) {
    const text = String(reply).trim();
    const label = text.match(/^\W*sense\W*?:\W*(\d+|none\b)\W*/i);
    if (!label) {
        return {passage: text, sense: 0};
    }
    const newline = text.indexOf("\n");
    const afterFirstLine = newline === -1 ? "" : text.slice(newline).trim();
    const passage = afterFirstLine || text.slice(label[0].length);
    return {
        passage: passage.replace(/^["']+|["']+$/g, "").trim(),
        sense: Number(label[1]) || 0
    };
}

/**
 * Builds the chat messages requesting 1 to 3 Japanese words that translate
 * the English word in the sense it has in the given context.
 * @param {string} word Word being studied.
 * @param {string} definitionText Plain-text definition of the word.
 * @param {string} context Text using the word in the intended sense, or "".
 * @return {Array<Object>} Chat messages.
 */
function buildJapaneseDefinitionMessages(word, definitionText, context) {
    const lines = [
        "English word: " + word,
        ...buildSenseLines(definitionText, context),
        "",
        "Give 1 to 3 Japanese words that translate this English word in the " +
            (context ? "sense it has in the original context" : "sense of the definition above") +
            ", for a learner of English.",
        "Use everyday Japanese only: no romaji, no English words, no " +
            "explanations, no example sentences.",
        "Return only the words, separated by a Japanese comma (、) when there " +
            "is more than one."
    ];
    return [
        {role: "system", content: DEEPSEEK_JAPANESE_SYSTEM_PROMPT},
        {role: "user", content: lines.join("\n")}
    ];
}

/**
 * Sends chat messages to the DeepSeek chat completions API and returns the
 * reply text. Requests are rejected once the daily token limit has been
 * reached, and the tokens reported by the API are added to today's usage
 * after a successful call.
 * @param {Array<Object>} messages Chat messages to send.
 * @return {Promise<string>} Trimmed reply text.
 */
async function requestDeepSeekChat(messages) {
    const apiKey = await getDeepSeekApiKey();
    if (!apiKey) {
        throw createDeepSeekError("DeepSeek API key is not configured.", "config");
    }
    const limit = await getDeepSeekDailyTokenLimit();
    if (limit > 0) {
        const usage = await getDeepSeekUsage();
        if (usage.tokens >= limit) {
            throw createDeepSeekError("Daily DeepSeek token limit reached.", "limit");
        }
    }
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timeoutId = controller && typeof setTimeout === "function"
        ? setTimeout(() => controller.abort(), DEEPSEEK_TIMEOUT_MS)
        : null;
    let response;
    try {
        response = await fetch(DEEPSEEK_API_URL, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + apiKey
            },
            body: JSON.stringify({
                model: DEEPSEEK_CHAT_MODEL,
                messages: messages,
                stream: false
            }),
            signal: controller ? controller.signal : undefined
        });
    } finally {
        if (timeoutId !== null && typeof clearTimeout === "function") {
            clearTimeout(timeoutId);
        }
    }
    if (!response.ok) {
        throw createDeepSeekError("DeepSeek request failed with status " + response.status + ".", "api");
    }
    const data = await response.json();
    const content = data && data.choices && data.choices[0] &&
        data.choices[0].message && data.choices[0].message.content;
    if (typeof content !== "string" || !content.trim()) {
        throw createDeepSeekError("DeepSeek returned an empty response.", "api");
    }
    const tokensUsed = data.usage && typeof data.usage.total_tokens === "number"
        ? data.usage.total_tokens
        : estimateTokens(messages.map(message => message.content).join(" ")) +
            estimateTokens(content);
    await recordDeepSeekUsage(tokensUsed);
    return content.trim().replace(/^["']+|["']+$/g, "").trim();
}

/**
 * Calls the DeepSeek chat completions API and returns the raw reply, to be
 * split into sense number and passage by parsePassageReply.
 * @param {string} word Word being studied.
 * @param {string} definitionText Plain-text definition of the word.
 * @param {string} originalPhrase Context from the page where the word appeared.
 * @return {Promise<string>} Sense line followed by a 2-3 sentence passage.
 */
async function generateExamplePhrase(word, definitionText, originalPhrase) {
    return requestDeepSeekChat(
        buildDeepSeekMessages(word, definitionText, originalPhrase)
    );
}

/**
 * Calls the DeepSeek chat completions API and returns 1 to 3 Japanese words
 * translating the word in the sense it has in the given context.
 * @param {string} word Word being studied.
 * @param {string} definitionText Plain-text definition of the word.
 * @param {string} context Text using the word in the intended sense, or "".
 * @return {Promise<string>} Generated Japanese words.
 */
async function generateJapaneseDefinition(word, definitionText, context) {
    return requestDeepSeekChat(
        buildJapaneseDefinitionMessages(word, definitionText, context)
    );
}
