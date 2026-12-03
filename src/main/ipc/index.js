const { registerNoteHandlers } = require("./noteHandlers.js");
const { registerWindowHandlers } = require("./windowHandlers.js");
const { registerUpdateHandlers } = require("./updateHandlers.js");
const { registerExportHandlers } = require("./exportHandlers.js");
const { registerKnowledgeHandlers } = require("./knowledgeHandlers.js");

function registerAllHandlers() {
  registerNoteHandlers();
  registerKnowledgeHandlers();
  registerWindowHandlers();
  registerUpdateHandlers();
  registerExportHandlers();
}

module.exports = { registerAllHandlers };
