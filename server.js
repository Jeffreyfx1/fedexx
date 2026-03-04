import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import session from "express-session";
import fs from "fs/promises";
import multer from "multer";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

// Ensure data directory exists
const DATA_DIR = path.join(__dirname, "data");
const SUBMISSIONS_FILE = path.join(DATA_DIR, "submissions.json");
const UPLOADS_DIR = path.join(__dirname, "uploads");

async function ensureDirectories() {
  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.mkdir(UPLOADS_DIR, { recursive: true });
  } catch (err) {
    console.error("Error creating directories:", err);
  }
}
ensureDirectories();

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, file.fieldname + "-" + uniqueSuffix + ext);
  }
});

const upload = multer({ 
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    const allowedTypes = /jpeg|jpg|png|gif|webp/;
    const ext = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mime = allowedTypes.test(file.mimetype);
    if (ext && mime) {
      return cb(null, true);
    }
    cb(new Error("Only image files are allowed"));
  }
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(__dirname));
app.use("/uploads", express.static(UPLOADS_DIR));

app.use(
  session({
    secret: process.env.SESSION_SECRET || "fedex_secret_key_change_this_in_production",
    resave: false,
    saveUninitialized: false,
    cookie: { secure: false, maxAge: 3600000 }
  })
);

// Load submissions from JSON file
async function loadSubmissions() {
  try {
    const data = await fs.readFile(SUBMISSIONS_FILE, "utf8");
    return JSON.parse(data);
  } catch (err) {
    return [];
  }
}

// Save submissions to JSON file
async function saveSubmissions(submissions) {
  try {
    await fs.writeFile(SUBMISSIONS_FILE, JSON.stringify(submissions, null, 2));
    return true;
  } catch (err) {
    console.error("Error saving submissions:", err);
    return false;
  }
}

// Default route (user form)
app.get("/", (_, res) => {
  res.sendFile(path.join(__dirname, "fedex-shipping.html"));
});

// Handle initial form submission (shipping info)
app.post("/submit", async (req, res) => {
  try {
    const data = req.body;
    
    if (!data.name || !data.phone || !data.address || !data.shipping || !data.payment) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const submissions = await loadSubmissions();
    const timestamp = new Date().toLocaleString();
    const submission = { 
      ...data, 
      timestamp, 
      id: Date.now().toString(),
      paymentStatus: "pending",
      paymentMethod: null,
      paymentDetails: null
    };
    
    submissions.unshift(submission);
    await saveSubmissions(submissions);

    console.log(`📝 New submission from ${data.name}:`, submission);
    res.json({ status: "ok", message: "Submission received", submissionId: submission.id });
  } catch (error) {
    console.error("Submit error:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// Get submission by ID
app.get("/submission/:id", async (req, res) => {
  try {
    const submissions = await loadSubmissions();
    const submission = submissions.find(s => s.id === req.params.id);
    
    if (!submission) {
      return res.status(404).json({ error: "Submission not found" });
    }
    
    res.json(submission);
  } catch (error) {
    console.error("Get submission error:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// Payment page
app.get("/payment", (req, res) => {
  res.sendFile(path.join(__dirname, "payment.html"));
});

// Handle gift card payment
app.post("/payment/giftcard", upload.fields([
  { name: "giftcardFront", maxCount: 1 },
  { name: "giftcardBack", maxCount: 1 }
]), async (req, res) => {
  try {
    const { submissionId, giftcardType } = req.body;
    
    if (!submissionId || !giftcardType) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const submissions = await loadSubmissions();
    const index = submissions.findIndex(s => s.id === submissionId);
    
    if (index === -1) {
      return res.status(404).json({ error: "Submission not found" });
    }

    const frontImage = req.files?.giftcardFront?.[0]?.filename;
    const backImage = req.files?.giftcardBack?.[0]?.filename;

    if (!frontImage || !backImage) {
      return res.status(400).json({ error: "Both front and back images are required" });
    }

    submissions[index].paymentStatus = "completed";
    submissions[index].paymentMethod = "giftcard";
    submissions[index].paymentDetails = {
      type: "giftcard",
      giftcardType,
      frontImage: `/uploads/${frontImage}`,
      backImage: `/uploads/${backImage}`,
      paidAt: new Date().toLocaleString()
    };

    await saveSubmissions(submissions);
    
    console.log(`💳 Gift card payment received for ${submissions[index].name}`);
    res.json({ status: "ok", message: "Payment submitted successfully" });
  } catch (error) {
    console.error("Gift card payment error:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// Handle ATM/Card payment
app.post("/payment/card", upload.fields([
  { name: "cardFront", maxCount: 1 },
  { name: "cardBack", maxCount: 1 }
]), async (req, res) => {
  try {
    const { submissionId, paymentType } = req.body;
    
    if (!submissionId || !paymentType) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const submissions = await loadSubmissions();
    const index = submissions.findIndex(s => s.id === submissionId);
    
    if (index === -1) {
      return res.status(404).json({ error: "Submission not found" });
    }

    let paymentDetails = {
      type: "card",
      paymentType, // 'manual' or 'upload'
      paidAt: new Date().toLocaleString()
    };

    if (paymentType === "manual") {
      const { cardNumber, cardHolder, expiryDate, cvv, cardType } = req.body;
      if (!cardNumber || !cardHolder || !expiryDate || !cvv) {
        return res.status(400).json({ error: "All card details are required" });
      }
      paymentDetails.cardInfo = {
        cardNumber: cardNumber.slice(-4), // Only store last 4 digits
        cardHolder,
        expiryDate,
        cardType: cardType || "unknown"
      };
    } else if (paymentType === "upload") {
      const frontImage = req.files?.cardFront?.[0]?.filename;
      const backImage = req.files?.cardBack?.[0]?.filename;
      
      if (!frontImage || !backImage) {
        return res.status(400).json({ error: "Both front and back card images are required" });
      }
      
      paymentDetails.frontImage = `/uploads/${frontImage}`;
      paymentDetails.backImage = `/uploads/${backImage}`;
    }

    submissions[index].paymentStatus = "completed";
    submissions[index].paymentMethod = "card";
    submissions[index].paymentDetails = paymentDetails;

    await saveSubmissions(submissions);
    
    console.log(`💳 Card payment received for ${submissions[index].name}`);
    res.json({ status: "ok", message: "Payment submitted successfully" });
  } catch (error) {
    console.error("Card payment error:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// Handle crypto wallet payment
app.post("/payment/crypto", async (req, res) => {
  try {
    const { submissionId, walletAddress, transactionHash, cryptoType, amount } = req.body;
    
    if (!submissionId || !walletAddress || !transactionHash || !cryptoType) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const submissions = await loadSubmissions();
    const index = submissions.findIndex(s => s.id === submissionId);
    
    if (index === -1) {
      return res.status(404).json({ error: "Submission not found" });
    }

    submissions[index].paymentStatus = "completed";
    submissions[index].paymentMethod = "crypto";
    submissions[index].paymentDetails = {
      type: "crypto",
      walletAddress,
      transactionHash,
      cryptoType,
      amount: amount || "N/A",
      paidAt: new Date().toLocaleString()
    };

    await saveSubmissions(submissions);
    
    console.log(`₿ Crypto payment received for ${submissions[index].name}`);
    res.json({ status: "ok", message: "Payment proof submitted successfully" });
  } catch (error) {
    console.error("Crypto payment error:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// Get old submissions (for admin)
app.get("/old-submissions", async (req, res) => {
  try {
    const submissions = await loadSubmissions();
    res.json(submissions);
  } catch (error) {
    console.error("Get old submissions error:", error);
    res.status(500).json({ error: "Server error" });
  }
});

// Login page
app.get("/login", (_, res) => {
  res.sendFile(path.join(__dirname, "admin-login.html"));
});

// Handle login
app.post("/login", (req, res) => {
  const { username, password } = req.body;

  if (username === "jephter" && password === "jephter") {
    req.session.loggedIn = true;
    req.session.username = username;
    return res.json({ success: true, message: "Login successful" });
  }

  res.status(401).json({ success: false, error: "Invalid username or password" });
});

// Check auth status
app.get("/auth-status", (req, res) => {
  res.json({ loggedIn: !!req.session.loggedIn });
});

// Protected submissions page
app.get("/submissions", (req, res) => {
  if (!req.session.loggedIn) return res.redirect("/login");
  res.sendFile(path.join(__dirname, "submissions.html"));
});

// Data API - protected
app.get("/data", async (req, res) => {
  if (!req.session.loggedIn) {
    return res.status(401).json({ error: "Unauthorized - Please login" });
  }
  const submissions = await loadSubmissions();
  res.json(submissions);
});

// Delete submission (admin only)
app.delete("/data/:id", async (req, res) => {
  if (!req.session.loggedIn) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  
  try {
    const submissions = await loadSubmissions();
    const index = submissions.findIndex(s => s.id === req.params.id);
    
    if (index > -1) {
      // Delete associated images if any
      const sub = submissions[index];
      if (sub.paymentDetails) {
        const images = [];
        if (sub.paymentDetails.frontImage) images.push(sub.paymentDetails.frontImage);
        if (sub.paymentDetails.backImage) images.push(sub.paymentDetails.backImage);
        
        for (const imgPath of images) {
          try {
            const fullPath = path.join(__dirname, imgPath);
            await fs.unlink(fullPath);
          } catch (e) {}
        }
      }
      
      submissions.splice(index, 1);
      await saveSubmissions(submissions);
      res.json({ success: true, message: "Deleted" });
    } else {
      res.status(404).json({ error: "Not found" });
    }
  } catch (err) {
    console.error("Delete error:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// Logout
app.get("/logout", (req, res) => {
  req.session.destroy(() => res.redirect("/login"));
});

// 404 handler
app.use((req, res) => {
  res.status(404).send("<h1>404 - Page Not Found</h1><a href='/'>Go Home</a>");
});

// Error handler for multer
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: "File upload error: " + err.message });
  }
  next(err);
});

// Start server
app.listen(PORT, () => {
  console.log(`✅ Server running on port ${PORT}`);
  console.log(`🌐 User form:  http://localhost:${PORT}`);
  console.log(`💳 Payment:    http://localhost:${PORT}/payment`);
  console.log(`🔐 Admin login: http://localhost:${PORT}/login`);
  console.log(`📋 Submissions: http://localhost:${PORT}/submissions`);
});