require("dotenv").config();

const express = require("express");
const cors = require("cors");
const fs = require("fs");
const multer = require("multer");
const Groq = require("groq-sdk");

// PDF Parse
const pdfParse = require("pdf-parse");

// LangChain
const {
  RecursiveCharacterTextSplitter,
} = require("@langchain/textsplitters");

const {
  HuggingFaceTransformersEmbeddings,
} = require(
  "@langchain/community/embeddings/huggingface_transformers"
);

const { ChatGroq } =
  require("@langchain/groq");

// ================================
// MEMORY VECTOR STORE
// ================================

let MemoryVectorStore;

try {
  MemoryVectorStore =
    require("langchain/vectorstores/memory").MemoryVectorStore;
} catch {
  MemoryVectorStore =
    require("@langchain/classic/vectorstores/memory").MemoryVectorStore;
}

// ================================
// EXPRESS APP
// ================================

const app = express();

app.use(cors());
app.use(express.json());

// ================================
// GLOBAL VARIABLES
// ================================

let vectorStore;
let llm;

// Conversation memory
let chatHistory = [];

// Groq Client
const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

// ================================
// MULTER STORAGE
// ================================

const storage = multer.diskStorage({
  destination: function (
    req,
    file,
    cb
  ) {
    cb(null, "uploads/");
  },

  filename: function (
    req,
    file,
    cb
  ) {
    cb(
      null,
      Date.now() + ".wav"
    );
  },
});

const upload = multer({
  storage,
});

// ================================
// READ PDF
// ================================

async function readPDF(filePath) {
  const dataBuffer =
    fs.readFileSync(filePath);

  const data =
    await pdfParse(dataBuffer);

  return data.text;
}

// ================================
// INITIALIZE RAG
// ================================

async function initializeRAG() {
  try {
    console.log("📄 Loading PDF...");

    // Read PDF
    const text =
      await readPDF("./sample.pdf");

    console.log("✂️ Splitting text...");

    // Split into chunks
    const splitter =
      new RecursiveCharacterTextSplitter({
        chunkSize: 1000,
        chunkOverlap: 200,
      });

    const splitDocs =
      await splitter.createDocuments([
        text,
      ]);

    console.log(
      "🧠 Creating embeddings..."
    );

    // Embeddings
    const embeddings =
      new HuggingFaceTransformersEmbeddings({
        modelName:
          "Xenova/all-MiniLM-L6-v2",
      });

    // Vector Store
    vectorStore =
      await MemoryVectorStore.fromDocuments(
        splitDocs,
        embeddings
      );

    console.log(
      "✅ Vector Store Ready"
    );

    // Groq LLM
    llm = new ChatGroq({
      apiKey:
        process.env.GROQ_API_KEY,

      model:
        "llama-3.1-8b-instant",

      temperature: 0,
    });

    console.log("🤖 LLM Ready");
  } catch (error) {
    console.log(
      "❌ RAG INIT ERROR:",
      error
    );
  }
}

// Initialize on startup
initializeRAG();

// ================================
// HEALTH ROUTE
// ================================

app.get("/", (req, res) => {
  res.json({
    success: true,
    message:
      "Animatrix Intelligence Running 🚀",
  });
});

// ================================
// PROMPT BUILDER
// ================================

function buildPrompt(
  question,
  context
) {
  return `
You are Animatrix Intelligence Assistant.

You are friendly, conversational, and intelligent.

IMPORTANT RULES:

1. Remember previous conversation carefully.

2. If the user introduced their name,
remember it and use it naturally.

3. For greetings and casual chat,
give VERY short responses.

Examples:
- "Hi!" 
- "Hello"
- "Hey, how can I help?"
- "Good morning!"

Do NOT give long introductions repeatedly.
Do NOT repeatedly say:
"Nice to meet you"
unless meeting user first time.

4. For company-related questions,
use the company report context.

5. If company information is unavailable,
say:
"I could not find that information in the company report."

====================
PREVIOUS CONVERSATION
====================

${chatHistory.join("\n")}

====================
COMPANY REPORT
====================

${context}

====================
CURRENT USER QUESTION
====================

${question}
`;
}

// ================================
// SAVE MEMORY
// ================================

function saveToMemory(
  question,
  answer
) {
  chatHistory.push(
    `Human: ${question}`
  );

  chatHistory.push(
    `Assistant: ${answer}`
  );

  // Keep only latest messages
  if (chatHistory.length > 20) {
    chatHistory =
      chatHistory.slice(-20);
  }

  console.log(
    "🧠 MEMORY:",
    chatHistory
  );
}

// ================================
// TEXT ASK ROUTE
// ================================

app.post("/ask", async (req, res) => {
  try {
    const { question } = req.body;

    // Validation
    if (!question) {
      return res.status(400).json({
        success: false,
        error:
          "Question is required",
      });
    }

    // Retrieve context
    const retriever =
      vectorStore.asRetriever(3);

    const relevantDocs =
      await retriever.invoke(question);

    // Combine context
    const context = relevantDocs
      .map((doc) => doc.pageContent)
      .join("\n\n");

    // Prompt
    const prompt =
      buildPrompt(
        question,
        context
      );

    // AI Response
    const response =
      await llm.invoke(prompt);

    // Save Memory
    saveToMemory(
      question,
      response.content
    );

    // Send Response
    res.json({
      success: true,
      question,
      answer: response.content,
    });
  } catch (error) {
    console.log(
      "❌ ASK ERROR:",
      error
    );

    res.status(500).json({
      success: false,
      error:
        "Something went wrong",
    });
  }
});

// ================================
// VOICE ASK ROUTE
// ================================

app.post(
  "/voice-ask",
  upload.single("audio"),
  async (req, res) => {
    try {
      // Audio path
      const audioPath =
        req.file.path;

      // Whisper Transcription
      const transcription =
        await groq.audio.transcriptions.create(
          {
            file: fs.createReadStream(
              audioPath
            ),

            model:
              "whisper-large-v3",
          }
        );

      const question =
        transcription.text;

      console.log(
        "🎤 User Said:",
        question
      );

      // Retrieve context
      const retriever =
        vectorStore.asRetriever(3);

      const relevantDocs =
        await retriever.invoke(
          question
        );

      // Combine context
      const context = relevantDocs
        .map(
          (doc) => doc.pageContent
        )
        .join("\n\n");

      // Prompt
      const prompt =
        buildPrompt(
          question,
          context
        );

      // AI Response
      const response =
        await llm.invoke(prompt);

      // Save Memory
      saveToMemory(
        question,
        response.content
      );

      // Delete audio file
      fs.unlinkSync(audioPath);

      // Send response
      res.json({
        success: true,
        question,
        answer:
          response.content,
      });
    } catch (error) {
      console.log(
        "❌ VOICE ERROR:",
        error
      );

      res.status(500).json({
        success: false,
        error:
          "Voice AI failed",
      });
    }
  }
);

// ================================
// START SERVER
// ================================

const PORT = 5000;

app.listen(PORT, () => {
  console.log(
    `🚀 Server running on http://localhost:${PORT}`
  );
});