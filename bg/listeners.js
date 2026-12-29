/**
 * This function sends an object to a tab through a message.
 * @param {number} ID of tab to which function sends the object.
 * @param {Object}  Object to be sent.
 */
function sendToTab(tabId, obj) {
    chrome.tabs.sendMessage(tabId, obj);
}

/**
 * Maps the card type configured in the options page to its Anki model.
 * @param {string} cardType "page" or "deepseek".
 * @return {Object} Model descriptor to use for the card.
 */
function modelForCardType(cardType) {
    return cardType === "deepseek" ? AI_MODEL : MINERVA_MODEL;
}

/**
 * Reads the percentage of people who know a word from the optional file
 * word_prevalence/prevalence.json, which is not part of the repository.
 * @param {string} word Word being added to Anki.
 * @return {Promise<string>} Bare number such as "64", so that Anki can sort by
 * it, or "" when the file or the word is missing.
 */
async function getPrevalenceForCard(word) {
    try {
        const url = chrome.runtime.getURL("word_prevalence/prevalence.json");
        const prevalences = await (await fetch(url)).json();
        const trimmed = word.trim();
        for (const key of [trimmed, trimmed.toLowerCase()]) {
            if (typeof prevalences[key] === "number") return String(prevalences[key]);
        }
    } catch (e) {
        // The file is optional: without it, the field is left blank.
    }
    return "";
}

/**
 * Routes an add-card request to the model selected in the options page.
 * @param {Object} request Message sent by the content script.
 * @return {Promise} Promise containing the new note id.
 */
async function addCardForRequest(request) {
    const prevalence = await getPrevalenceForCard(request.word);
    if (request.cardType === "deepseek") {
        return addAiCard(
            request.id, request.word, request.phrase, request.originalPhrase,
            request.dfn, request.pageTitle, request.dateCreated,
            request.frequency, request.ipa, request.japaneseDefinition,
            prevalence
        );
    }
    return addCard(
        request.id, request.word, request.phrase, request.dfn,
        request.pageTitle, request.dateCreated, request.frequency,
        request.ipa, prevalence
    );
}

/**
 * This function handles a message received from some content script,
 * deciding what to do based on the msgType field embedded in the 
 * request message.
 * @param {Object} Request from content script.
 * @param {Object} Information about the tab which sent request.
 */
async function messageHandler (request, sender) {
    var retObj = {};
    var failureReason = null;
    switch (request.msgType) {
        case "getDeckNames":
            retObj = await getDeckNames();
            break;
        case "addCard":
            retObj = await addCardForRequest(request).catch( error => {});
            break;
        case "generateExamplePhrase": {
            retObj = await generateExamplePhrase(
                request.word, request.definition, request.originalPhrase
            ).catch( error => {
                failureReason = error && error.reason ? error.reason : null;
            });
            const {passage, sense} = parsePassageReply(retObj || "");
            retObj = null;
            if (passage) {
                // Without page context, the passage itself fixes the sense.
                const japaneseDefinition = await generateJapaneseDefinition(
                    request.word, request.definition,
                    request.originalPhrase || passage
                ).catch( () => "" );
                sendToTab(sender.tab.id, {
                    "msgType": request.msgType,
                    "msg": {
                        "state": "success",
                        "result": passage,
                        "sense": sense,
                        "japaneseDefinition": japaneseDefinition
                    }
                });
                return;
            }
            break;
        }
        case "checkAnki":
            retObj = await getAnkiVersion().catch( error => {});
            break;
        case "checkWordExists":
            retObj = await wordExistsInDeck(
                request.word, modelForCardType(request.cardType)
            ).catch( error => {});
            break;
        default:
            break;
    }
    if (typeof retObj === 'number' || typeof retObj === 'boolean' ||
        typeof retObj === 'string') {
        retObj = {state: 'success', result: retObj};
    } else {
        retObj = {state: "failure"};
        if (failureReason) {
            retObj.reason = failureReason;
        }
    }
    sendToTab(sender.tab.id, {"msgType": request.msgType, "msg": retObj});
}


chrome.runtime.onMessage.addListener( messageHandler );
