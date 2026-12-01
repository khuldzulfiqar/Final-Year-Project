const express = require("express");
const router = express.Router();
const adminAuth = require("../middleware/adminAuth");

// 🔒 every route below needs a valid admin token
router.use(adminAuth);

const User = require("../models/User");
const Appointment = require("../models/Appointment");
const Review = require("../models/Review");
const nodemailer = require("nodemailer");

function createTransporter() {
  return nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS
    }
  });
}


/* =========================
   MANAGE PATIENTS (FR_19)
========================= */

// get all patients
router.get("/patients", async (req, res) => {
  try {
    const patients = await User.find({ role: "patient" });
    res.json(patients);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});
router.get("/patient/:id", async (req, res) => {
  try {
    const patient = await User.findOne({
      _id: req.params.id,
      role: "patient"
    }).select("-password");

    if (!patient) {
      return res.status(404).json({ message: "Not found" });
    }

    res.json(patient);

  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// delete patient
router.delete("/patient/:id", async (req, res) => {
  try {
    const user = await User.findById(req.params.id);

    if (!user) {
      return res.status(404).json({ success: false, message: "Not found" });
    }

    await User.findByIdAndDelete(req.params.id);
    await require("../models/Message").deleteMany({ $or: [{ sender: req.params.id }, { receiver: req.params.id }] });

    // 📩 EMAIL SEND
    await createTransporter().sendMail({
      from: `"MindBridge Admin" <${process.env.EMAIL_USER}>`,
      to: user.email,
      subject: "Account Deleted - MindBridge",
      html: `
        <div style="font-family:Arial;padding:20px">
          <h2>Hello ${user.fullName}</h2>
          <p>Your <b>patient account</b> has been deleted by admin.</p>
          <p>If you think this is a mistake, please contact support.</p>
        </div>
      `
    });

    res.json({ message: "Patient deleted + email sent" });

  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});







/* =========================
   MANAGE PSYCHIATRISTS (FR_20)
========================= */




// 1️⃣ Get all psychiatrists
router.get("/psychiatrists", async (req, res) => {
  try {
    const { search } = req.query;
    let filter = { role: "psychiatrist" };

    if (search) {
      const regex = new RegExp(search, "i");
      filter["$or"] = [
        { fullName: regex },
        { email: regex },
        { specialization: regex }
      ];
    }

    const psychiatrists = await User.find(filter);
    res.json(psychiatrists);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// 2️⃣ Approve psychiatrist
router.put("/approve/:id", async (req, res) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { status: "Approved" },
      { new: true }
    );

    if (!user) return res.status(404).json({ message: "User not found" });

    // 📩 EMAIL SEND
    await createTransporter().sendMail({
      from: `"MindBridge Admin" <${process.env.EMAIL_USER}>`,
      to: user.email,
      subject: "🎉 Account Approved - MindBridge",
      html: `
        <div style="font-family:Arial;padding:20px">
          <h2>Congratulations ${user.fullName}</h2>
          <p>Your psychiatrist account has been <b>APPROVED</b> by admin.</p>
          <p>You can now login and start receiving appointments.</p>
        </div>
      `
    });

    res.json({ message: "Psychiatrist approved + email sent" });

  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// 3️⃣ Reject psychiatrist
router.put("/reject/:id", async (req, res) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { status: "Rejected" },
      { new: true }
    );

    if (!user) return res.status(404).json({ message: "User not found" });

    // 📩 EMAIL SEND
    await createTransporter().sendMail({
      from: `"MindBridge Admin" <${process.env.EMAIL_USER}>`,
      to: user.email,
      subject: "Account Rejected - MindBridge",
      html: `
        <div style="font-family:Arial;padding:20px">
          <h2>Hello ${user.fullName}</h2>
          <p>Sorry, your psychiatrist account has been <b>REJECTED</b> by admin.</p>
          <p>You may contact support for more details.</p>
        </div>
      `
    });

    res.json({ message: "Psychiatrist rejected + email sent" });

  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// 4️⃣ Delete psychiatrist
router.delete("/delete/:id", async (req, res) => {
  try {
    const user = await User.findById(req.params.id);

    if (!user) {
      return res.status(404).json({ message: "Psychiatrist not found" });
    }

    await User.findByIdAndDelete(req.params.id);
    await require("../models/Message").deleteMany({ $or: [{ sender: req.params.id }, { receiver: req.params.id }] });

    // 📩 EMAIL SEND
    await createTransporter().sendMail({
      from: `"MindBridge Admin" <${process.env.EMAIL_USER}>`,
      to: user.email,
      subject: "Account Deleted - MindBridge",
      html: `
        <div style="font-family:Arial;padding:20px">
          <h2>Hello Dr. ${user.fullName}</h2>
          <p>Your <b>psychiatrist account</b> has been deleted by admin.</p>
          <p>You will no longer be able to access the system.</p>
        </div>
      `
    });

    res.json({ message: "Psychiatrist deleted + email sent" });

  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});



/* =========================
   MANAGE APPOINTMENTS (FR_21)
========================= */

router.get("/appointments", async (req, res) => {
  try {
    const { status, search } = req.query;

    let filter = {};

    // ✅ STATUS FILTER
    if (status) {
      filter.status = String(status).toLowerCase();
    }

    let appointments = await Appointment.find(filter)
      .populate("patient")
      .populate("psychiatrist");

    // ✅ SEARCH FILTER
    if (search) {
      const q = search.toLowerCase();
      appointments = appointments.filter(app =>
        (app.patient?.fullName || app.patientName || "").toLowerCase().includes(q) ||
        (app.psychiatrist?.fullName || app.psychiatristName || "").toLowerCase().includes(q)
      );
    }

    res.json(appointments);

  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});


/* =========================
   MANAGE REVIEWS (FR_22)
========================= */



router.get("/reviews", async (req, res) => {
  try {

    const { search } = req.query;

    let filter = {};

    let reviews = await Review.find()
      .populate("patient", "fullName email")
      .populate("psychiatrist", "fullName email")
      .sort({ createdAt: -1 });

    // ✅ SEARCH FILTER
    if (search) {
      reviews = reviews.filter(r =>
        (r.patient?.fullName || r.patientName || "").toLowerCase().includes(search.toLowerCase()) ||
        (r.psychiatrist?.fullName || r.psychiatristName || "").toLowerCase().includes(search.toLowerCase()) ||
        r.comment?.toLowerCase().includes(search.toLowerCase())
      );
    }

    res.json(reviews);

  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});
router.delete("/reviews/delete/:id", async (req, res) => {

  try {

    await Review.findByIdAndDelete(req.params.id);

    res.json({ message: "Review deleted successfully" });

  } catch (err) {

    res.status(500).json({ message: err.message });

  }

});
router.get("/dashboard-counts", async (req, res) => {
  try {
    const [patients, psychiatrists, appointments, reviews] = await Promise.all([
      User.countDocuments({ role: "patient" }),
      User.countDocuments({ role: "psychiatrist" }),
      Appointment.countDocuments(),
      Review.countDocuments()
    ]);

    res.json({ patients, psychiatrists, appointments, reviews });

  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

/* =========================
   REPORTS (session-date based)
   GET /api/admin/reports/psychiatrists
   GET /api/admin/reports/patients
   Query: period=weekly|15days|monthly|custom  (custom needs from & to as YYYY-MM-DD)
   Read-only: nothing here changes any existing data or route.
========================= */

// local date -> "YYYY-MM-DD" (same format Appointment.date is stored in)
function reportDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// weekly = last 7 days, 15days = last 15 days, monthly = last 30 days (all ending today)
function resolveReportRange(query) {
  const period = String(query.period || "weekly").toLowerCase();
  const days = { weekly: 7, "15days": 15, monthly: 30 };
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;

  if (period === "custom") {
    const { from, to } = query;
    if (!dateRe.test(from || "") || !dateRe.test(to || ""))
      return { error: "Please select a valid From and To date" };
    if (from > to) return { error: "From date cannot be after To date" };
    const diff = (new Date(to) - new Date(from)) / 86400000;
    if (diff > 366) return { error: "Custom range cannot be longer than 1 year" };
    return { period, from, to };
  }

  if (!days[period]) return { error: "Invalid period" };
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - (days[period] - 1));
  return { period, from: reportDateStr(start), to: reportDateStr(end) };
}

async function buildReport(kind, query) {
  const range = resolveReportRange(query);
  if (range.error) return { error: range.error };

  const isDoctor = kind === "psychiatrists";
  const key = isDoctor ? "psychiatrist" : "patient";          // who the rows are grouped by
  const nameField = isDoctor ? "psychiatristName" : "patientName";
  const otherKey = isDoctor ? "patient" : "psychiatrist";     // unique patients seen / unique doctors visited

  const count = (cond) => ({ $sum: { $cond: [cond, 1, 0] } });
  const is = (field, val) => ({ $eq: ["$" + field, val] });

  const grouped = await Appointment.aggregate([
    { $match: { date: { $gte: range.from, $lte: range.to } } },
    {
      $group: {
        _id: "$" + key,
        name: { $last: "$" + nameField },
        total: { $sum: 1 },
        pending: count(is("status", "pending")),
        acceptedOnly: count(is("status", "accepted")),
        rejected: count(is("status", "rejected")),
        completed: count(is("status", "completed")),
        expired: count(is("status", "expired")),
        onlineCompleted: count({ $and: [is("status", "completed"), is("consultationMode", "online")] }),
        inPersonCompleted: count({ $and: [is("status", "completed"), is("consultationMode", "inPerson")] }),
        revenue: {
          $sum: { $cond: [is("paymentStatus", "paid"), { $ifNull: ["$paymentAmount", 0] }, 0] }
        },
        others: { $addToSet: "$" + otherKey }
      }
    }
  ]);

  // current names (and specialization) from the users that still exist
  const users = await User.find({ _id: { $in: grouped.map(g => g._id) } }).select("fullName specialization");
  const userMap = new Map(users.map(u => [String(u._id), u]));

  const rows = grouped.map(g => {
    const u = userMap.get(String(g._id));
    // Doctor "accepted" = every appointment the doctor accepted: still accepted + completed + expired (patient did not pay in time)
    const accepted = g.acceptedOnly + g.completed + g.expired;
    const decided = accepted + g.rejected;
    return {
      id: g._id,
      name: u ? u.fullName : (g.name ? `${g.name} (deleted)` : "—"),
      specialization: u ? (u.specialization || "") : "",
      total: g.total,
      pending: g.pending,
      accepted,
      rejected: g.rejected,
      completed: g.completed,
      expired: g.expired,
      onlineCompleted: g.onlineCompleted,
      inPersonCompleted: g.inPersonCompleted,
      acceptanceRate: decided ? Math.round((accepted / decided) * 100) : 0,
      completionRate: accepted ? Math.round((g.completed / accepted) * 100) : 0,
      revenue: g.revenue,
      uniqueOthers: g.others.length
    };
  }).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  const sum = (f) => rows.reduce((t, r) => t + r[f], 0);
  const summary = {
    people: rows.length,
    total: sum("total"),
    pending: sum("pending"),
    accepted: sum("accepted"),
    rejected: sum("rejected"),
    completed: sum("completed"),
    expired: sum("expired"),
    onlineCompleted: sum("onlineCompleted"),
    inPersonCompleted: sum("inPersonCompleted"),
    revenue: sum("revenue")
  };

  return { success: true, type: kind, period: range.period, from: range.from, to: range.to, summary, rows };
}

router.get("/reports/psychiatrists", async (req, res) => {
  try {
    const data = await buildReport("psychiatrists", req.query);
    if (data.error) return res.status(400).json({ success: false, message: data.error });
    res.json(data);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get("/reports/patients", async (req, res) => {
  try {
    const data = await buildReport("patients", req.query);
    if (data.error) return res.status(400).json({ success: false, message: data.error });
    res.json(data);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;