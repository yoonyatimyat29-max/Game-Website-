import express from "express";
import { createServer as createViteServer } from "vite";
import Database from "better-sqlite3";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import { Server } from "socket.io";
import { createServer } from "http";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const db = new Database("app.db");

// Initialize Database
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    last_name TEXT,
    points INTEGER DEFAULT 0,
    inviter_id TEXT,
    last_ad_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT,
    reward INTEGER,
    link TEXT,
    type TEXT -- 'channel', 'group', 'ad', 'video'
  );

  CREATE TABLE IF NOT EXISTS user_tasks (
    user_id TEXT,
    task_id TEXT,
    completed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, task_id)
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );
`);

// Ensure last_ad_at exists
try {
  db.exec("ALTER TABLE users ADD COLUMN last_ad_at DATETIME");
} catch (e) {
  // Column already exists
}

// Seed settings
const ownerIdSetting = db.prepare("SELECT * FROM settings WHERE key = 'owner_id'").get();
if (!ownerIdSetting) {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("owner_id", "12345"); // Default, will be updated on first sync
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("owner_wallet", "");
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("total_revenue", "0");
}

// Seed initial tasks if empty
db.prepare("DELETE FROM tasks").run(); // Refresh tasks with new links
const insertTask = db.prepare("INSERT INTO tasks (id, title, reward, link, type) VALUES (?, ?, ?, ?, ?)");
insertTask.run("task_1", "Join Heartopia Channel", 100, "https://t.me/Heartopia_Myanmar", "channel");
insertTask.run("task_2", "Join Heartopia Group", 100, "https://t.me/HeartopiaGroups", "group");
insertTask.run("ad_1", "Visit Money Myanmar Bot", 50, "https://t.me/Money_Myanmar_2026bot", "ad");
insertTask.run("video_1", "Watch Ad Video", 150, "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "video");

async function startServer() {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: "*" }
  });

  const PORT = 3000;

  app.use(cors());
  app.use(express.json());

  // Health check
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", time: new Date().toISOString() });
  });

  // --- Socket.io Matchmaking ---
  let waitingPlayer: { socketId: string, userId: string, username: string } | null = null;
  const activeGames = new Map<string, any>();

  io.on("connection", (socket) => {
    console.log("User connected:", socket.id);

    socket.on("join_matchmaking", ({ userId, username }) => {
      if (waitingPlayer && waitingPlayer.userId !== userId) {
        // Match found
        const roomId = `room_${waitingPlayer.userId}_${userId}`;
        const opponent = waitingPlayer;
        waitingPlayer = null;

        socket.join(roomId);
        io.to(opponent.socketId).socketsJoin(roomId);

        const gameState = {
          roomId,
          players: [
            { id: opponent.userId, username: opponent.username, socketId: opponent.socketId },
            { id: userId, username: username, socketId: socket.id }
          ],
          turn: 0,
          deck: [], // Will be initialized by client or server
          discardPile: [],
          status: "playing"
        };
        activeGames.set(roomId, gameState);

        io.to(roomId).emit("match_found", gameState);
      } else {
        waitingPlayer = { socketId: socket.id, userId, username };
        socket.emit("waiting_for_opponent");
      }
    });

    socket.on("game_action", (data) => {
      const { roomId, action, payload } = data;
      // Broadcast action to the other player in the room
      socket.to(roomId).emit("opponent_action", { action, payload });
    });

    socket.on("disconnect", () => {
      if (waitingPlayer?.socketId === socket.id) {
        waitingPlayer = null;
      }
    });
  });

  // API Routes
  app.post("/api/user/sync", (req, res) => {
    const { id, username, first_name, last_name, inviter_id } = req.body;
    if (!id) return res.status(400).json({ error: "Missing ID" });

    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(id.toString()) as any;

    if (!user) {
      db.prepare("INSERT INTO users (id, username, first_name, last_name, inviter_id) VALUES (?, ?, ?, ?, ?)")
        .run(id.toString(), username, first_name, last_name, inviter_id);
      
      if (inviter_id) {
        db.prepare("UPDATE users SET points = points + 500 WHERE id = ?").run(inviter_id.toString());
      }
    } else {
      db.prepare("UPDATE users SET username = ?, first_name = ?, last_name = ? WHERE id = ?")
        .run(username, first_name, last_name, id.toString());
    }

    const updatedUser = db.prepare("SELECT * FROM users WHERE id = ?").get(id.toString()) as any;
    const ownerId = db.prepare("SELECT value FROM settings WHERE key = 'owner_id'").get() as any;
    
    // If no owner is set or owner is default, make this user the owner (for setup)
    if (ownerId.value === "12345") {
      db.prepare("UPDATE settings SET value = ? WHERE key = 'owner_id'").run(id.toString());
      updatedUser.is_owner = true;
    } else {
      updatedUser.is_owner = updatedUser.id === ownerId.value;
    }

    res.json(updatedUser);
  });

  app.get("/api/user/:id", (req, res) => {
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.params.id) as any;
    if (!user) return res.status(404).json({ error: "User not found" });
    
    const ownerId = db.prepare("SELECT value FROM settings WHERE key = 'owner_id'").get() as any;
    user.is_owner = user.id === ownerId.value;
    
    res.json(user);
  });

  app.get("/api/owner/stats", (req, res) => {
    const revenue = db.prepare("SELECT value FROM settings WHERE key = 'total_revenue'").get() as any;
    const wallet = db.prepare("SELECT value FROM settings WHERE key = 'owner_wallet'").get() as any;
    res.json({ totalRevenue: parseFloat(revenue.value), ownerWallet: wallet.value });
  });

  app.post("/api/owner/wallet", (req, res) => {
    const { wallet } = req.body;
    db.prepare("UPDATE settings SET value = ? WHERE key = 'owner_wallet'").run(wallet);
    res.json({ success: true });
  });

  app.get("/api/tasks", (req, res) => {
    const tasks = db.prepare("SELECT * FROM tasks").all();
    res.json(tasks);
  });

  app.get("/api/user/:id/tasks", (req, res) => {
    const completed = db.prepare("SELECT task_id FROM user_tasks WHERE user_id = ?").all(req.params.id);
    res.json(completed.map((t: any) => t.task_id));
  });

  app.post("/api/tasks/complete", (req, res) => {
    const { user_id, task_id } = req.body;
    const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(task_id) as any;
    if (!task) return res.status(404).json({ error: "Task not found" });

    try {
      db.prepare("INSERT INTO user_tasks (user_id, task_id) VALUES (?, ?)").run(user_id.toString(), task_id);
      db.prepare("UPDATE users SET points = points + ? WHERE id = ?").run(task.reward, user_id.toString());
      
      // Increase owner revenue (simulated: 0.01 TON per task)
      db.prepare("UPDATE settings SET value = CAST(CAST(value AS REAL) + 0.01 AS TEXT) WHERE key = 'total_revenue'").run();
      
      res.json({ success: true, reward: task.reward });
    } catch (e) {
      res.status(400).json({ error: "Task already completed or error occurred" });
    }
  });

  app.post("/api/user/ad-reward", (req, res) => {
    const { user_id } = req.body;
    const user = db.prepare("SELECT last_ad_at FROM users WHERE id = ?").get(user_id.toString()) as any;
    
    if (!user) return res.status(404).json({ error: "User not found" });

    const now = new Date();
    const lastAd = user.last_ad_at ? new Date(user.last_ad_at) : new Date(0);
    const diffMinutes = (now.getTime() - lastAd.getTime()) / (1000 * 60);

    if (diffMinutes < 5) {
      const remaining = Math.ceil(5 - diffMinutes);
      return res.status(400).json({ error: `Please wait ${remaining} more minutes.` });
    }

    const reward = 100;
    db.prepare("UPDATE users SET points = points + ?, last_ad_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(reward, user_id.toString());
    
    // Increase owner revenue
    db.prepare("UPDATE settings SET value = CAST(CAST(value AS REAL) + 0.05 AS TEXT) WHERE key = 'total_revenue'").run();

    res.json({ success: true, reward, last_ad_at: new Date().toISOString() });
  });

  app.post("/api/game/reward", (req, res) => {
    const { user_id, points } = req.body;
    db.prepare("UPDATE users SET points = points + ? WHERE id = ?").run(points, user_id.toString());
    res.json({ success: true });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, "dist")));
    app.get("*", (req, res) => {
      res.sendFile(path.join(__dirname, "dist", "index.html"));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
