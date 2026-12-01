const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const Appointment = require('../models/Appointment');
const User = require('../models/User');
const nodemailer = require('nodemailer');
const Prescription = require('../models/Prescription');
const { meetingState, buildJoinInfo, slotWindow, EARLY_MIN } = require('../utils/meeting');

const JWT_SECRET = process.env.JWT_SECRET || 'mindbridge-jwt-secret';

function getUser(req) {
  const token = req.headers.authorization && req.headers.authorization.split(' ')[1];
  if (!token) return null;
  try { return jwt.verify(token, JWT_SECRET); } catch { return null; }
}

// Generate 1-hour slots from psychiatrist timeSlots
function generateHourlySlots(timeSlots) {
  const slots = [];
  if (!timeSlots || timeSlots.length === 0) return slots;
  timeSlots.forEach(ts => {
    let [startH, startM] = ts.start.split(':').map(Number);
    let [endH, endM] = ts.end.split(':').map(Number);
    let current = startH * 60 + startM;
    const end = endH * 60 + endM;
    while (current + 60 <= end) {
      const hStart = String(Math.floor(current / 60)).padStart(2, '0');
      const mStart = String(current % 60).padStart(2, '0');
      const hEnd = String(Math.floor((current + 60) / 60)).padStart(2, '0');
      const mEnd = String((current + 60) % 60).padStart(2, '0');
      slots.push(`${hStart}:${mStart} – ${hEnd}:${mEnd}`);
      current += 60;
    }
  });
  return slots;
}
// Hourly slots a psychiatrist offers on a given date ("YYYY-MM-DD").
// Returns { dayName, slots } where slots is null if he/she does not sit that day.
function getSlotsForDate(psy, date) {
  const [y, m, d] = date.split('-').map(Number);
  const dayName = new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long' });

  if (psy.weeklySchedule && psy.weeklySchedule.length > 0) {
    const entry = psy.weeklySchedule.find(e => e.day === dayName);
    return { dayName, slots: entry ? generateHourlySlots(entry.slots) : null };
  }

  // Legacy profiles: same hours on every available day
  if (psy.availableDays && psy.availableDays.length > 0 && !psy.availableDays.includes(dayName))
    return { dayName, slots: null };
  return { dayName, slots: generateHourlySlots(psy.timeSlots) };
}

// Has the appointment slot finished? (date is "YYYY-MM-DD", timeSlot is "HH:MM – HH:MM")
function hasAppointmentPassed(date, timeSlot) {
  const [y, m, d] = date.split('-').map(Number);
  const endPart = (timeSlot || '').split(/[–-]/)[1];
  let endH = 23, endM = 59; // if the slot can't be parsed, fall back to end of that day
  if (endPart) {
    const [h, min] = endPart.trim().split(':').map(Number);
    if (!isNaN(h) && !isNaN(min)) { endH = h; endM = min; }
  }
  return new Date() >= new Date(y, m - 1, d, endH, endM);
}

// "HH:MM – HH:MM" -> { start, end } in minutes since midnight (null if it can't be parsed)
function slotToMinutes(timeSlot) {
  const parts = (timeSlot || '').split(/[–-]/);
  if (parts.length < 2) return null;
  const toMin = t => { const [h, m] = t.trim().split(':').map(Number); return isNaN(h) || isNaN(m) ? null : h * 60 + m; };
  const start = toMin(parts[0]), end = toMin(parts[1]);
  return start === null || end === null ? null : { start, end };
}

// Does this patient already hold an ACTIVE (pending / accepted) appointment on that date
// whose time overlaps the given slot? Works across ALL doctors, and catches partial overlaps
// (e.g. 09:00 – 10:00 with one doctor vs 09:30 – 10:30 with another).
async function findPatientTimeConflict(patientId, date, timeSlot) {
  const wanted = slotToMinutes(timeSlot);
  const sameDay = await Appointment.find({
    patient: patientId,
    date,
    status: { $in: ['pending', 'accepted'] }
  });
  return sameDay.find(a => {
    if (a.timeSlot === timeSlot) return true;
    const other = slotToMinutes(a.timeSlot);
    return wanted && other && wanted.start < other.end && other.start < wanted.end;
  }) || null;
}

function createTransporter() {
  return nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS
    }
  });
}

// FR_11-03: Get available time slots for a psychiatrist on a date
router.get('/slots/:psychiatristId', async (req, res) => {
  try {
    const psy = await User.findById(req.params.psychiatristId);
    if (!psy) return res.status(404).json({ success: false, message: 'Psychiatrist not found' });

    const { date } = req.query;

    // No date: return the union of all slots (rarely used)
    if (!date) {
      let all = [];
      if (psy.weeklySchedule && psy.weeklySchedule.length > 0)
        psy.weeklySchedule.forEach(e => { all = all.concat(generateHourlySlots(e.slots)); });
      else all = generateHourlySlots(psy.timeSlots);
      return res.json({ success: true, slots: [...new Set(all)], availableDays: psy.availableDays });
    }

    const { dayName, slots: allSlots } = getSlotsForDate(psy, date);
    if (!allSlots)
      return res.json({ success: true, slots: [], message: `Not available on ${dayName}`, availableDays: psy.availableDays });

    // Remove already booked slots for this date
    const booked = await Appointment.find({
      psychiatrist: req.params.psychiatristId,
      date,
      status: { $nin: ['rejected', 'expired'] }
    }).select('timeSlot');
    const bookedSlots = booked.map(b => b.timeSlot);
    let available = allSlots.filter(s => !bookedSlots.includes(s));

    // If a patient is logged in, also hide slots that overlap one of THEIR OWN active appointments
    const viewer = getUser(req);
    if (viewer) {
      const mine = await Appointment.find({
        patient: viewer.id,
        date,
        status: { $in: ['pending', 'accepted'] }
      }).select('timeSlot');
      if (mine.length) {
        available = available.filter(s => {
          const w = slotToMinutes(s);
          return !mine.some(a => {
            if (a.timeSlot === s) return true;
            const o = slotToMinutes(a.timeSlot);
            return w && o && w.start < o.end && o.start < w.end;
          });
        });
      }
    }
    return res.json({ success: true, slots: available, availableDays: psy.availableDays });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// FR_11: Book appointment
router.post('/book', async (req, res) => {
  try {
    const decoded = getUser(req);
    if (!decoded) return res.status(401).json({ success: false, message: 'Please login first' });

    const patient = await User.findById(decoded.id);
    if (!patient || patient.role !== 'patient')
      return res.status(403).json({ success: false, message: 'Only patients can book appointments' });

    const { psychiatristId, date, timeSlot, consultationMode, notes } = req.body;
    if (!psychiatristId || !date || !timeSlot || !consultationMode)
      return res.status(400).json({ success: false, message: 'All fields are required' });

    const psy = await User.findById(psychiatristId);
    if (!psy) return res.status(404).json({ success: false, message: 'Psychiatrist not found' });

    // Slot must belong to the psychiatrist's schedule for that weekday
    const { dayName: bookDay, slots: daySlots } = getSlotsForDate(psy, date);
    if (!daySlots)
      return res.status(400).json({ success: false, message: `Dr. ${psy.fullName} is not available on ${bookDay}` });
    if (!daySlots.includes(timeSlot))
      return res.status(400).json({ success: false, message: `That time slot is not available on ${bookDay}. Please choose another.` });

    // Check slot not already booked
    const existing = await Appointment.findOne({
      psychiatrist: psychiatristId,
      date,
      timeSlot,
      status: { $in: ['pending', 'accepted', 'completed'] }
    });

    if (existing) {
      return res.status(400).json({
        success: false,
        message: 'This slot is already booked. Please choose another time.'
      });
    }

    // A patient cannot hold two active appointments at the same time (any doctor, overlapping times count too)
    const timeConflict = await findPatientTimeConflict(decoded.id, date, timeSlot);
    if (timeConflict) {
      return res.status(400).json({
        success: false,
        message: `You already have an appointment with Dr. ${timeConflict.psychiatristName} on ${date} at ${timeConflict.timeSlot} (${timeConflict.status}). You cannot book another appointment at the same time.`
      });
    }
    const [sh, sm] = timeSlot.split('–')[0].trim().split(':').map(Number);
    const [eh, em] = timeSlot.split('–')[1].trim().split(':').map(Number);

    const startMin = sh * 60 + sm;
    const endMin = eh * 60 + em;

    if (endMin - startMin < 60) {
      return res.status(400).json({
        success: false,
        message: 'Appointment must be at least 1 hour'
      });
    }

    const appointment = new Appointment({
      patient: decoded.id,
      psychiatrist: psychiatristId,
      patientName: patient.fullName,
      psychiatristName: psy.fullName,
      date, timeSlot, consultationMode,
      notes: notes || ''
    });

    try {
      await appointment.save();

      return res.json({
        success: true,
        message: 'Appointment booked successfully!',
        appointment
      });

    } catch (err) {
      if (err.code === 11000) {
        return res.status(400).json({
          success: false,
          message: 'This time slot is already booked by another patient'
        });
      }

      return res.status(500).json({
        success: false,
        message: err.message
      });
    }
    res.json({ success: true, message: 'Appointment request submitted successfully!', appointment });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// FR_16: Get appointments for psychiatrist
router.get('/psychiatrist', async (req, res) => {
  try {
    const decoded = getUser(req);
    if (!decoded) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const { status, date } = req.query;
    const filter = { psychiatrist: decoded.id };
    if (status) filter.status = status;
    if (date) filter.date = date;

    const appointments = await Appointment.find(filter).sort({ createdAt: -1 });
    res.json({ success: true, appointments });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// FR_11-07: Get appointments for patient
router.get('/patient', async (req, res) => {
  try {
    const decoded = getUser(req);
    if (!decoded) return res.status(401).json({ success: false, message: 'Not authenticated' });
    const appointments = await Appointment.find({ patient: decoded.id }).sort({ createdAt: -1 });
    res.json({ success: true, appointments });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});



// FR_17-04 & FR_17-05: Accept or Reject
router.put('/:id/action', async (req, res) => {
  try {
    const decoded = getUser(req);
    if (!decoded) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const { action, rejectionReason } = req.body;
    if (!['accepted', 'rejected'].includes(action))
      return res.status(400).json({ success: false, message: 'Invalid action' });

    // FR_17-06: Require reason for rejection
    if (action === 'rejected' && !rejectionReason)
      return res.status(400).json({ success: false, message: 'Please provide a reason for rejection' });

    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) return res.status(404).json({ success: false, message: 'Appointment not found' });

    if (appointment.psychiatrist.toString() !== decoded.id)
      return res.status(403).json({ success: false, message: 'Not authorized' });
    if (appointment.status !== 'pending')
      return res.status(400).json({ success: false, message: 'Only pending appointment requests can be accepted or rejected' });

    // Online appointment: nothing to paste. The meeting room is created automatically when it is time to join.
    if (action === 'accepted' && appointment.consultationMode === 'online') {
      appointment.meetingProvider = 'jitsi';
    }

    appointment.status = action;

    if (action === 'accepted') {
      appointment.paymentStatus = 'unpaid';
      appointment.paymentDeadline = new Date(Date.now() + (Number(process.env.PAYMENT_DEADLINE_HOURS) || 24) * 60 * 60 * 1000);
      appointment.paymentAmount = null; // Snapshot is set when Checkout is created.
      appointment.paymentCurrency = '';
      appointment.safepayTrackerToken = '';
      appointment.safepayReferenceCode = '';
      appointment.paidAt = null;
    }

    if (action === 'rejected') {
      appointment.rejectionReason = rejectionReason;
    }

    await appointment.save();

    // 👇 PATIENT FETCH
    const patient = await User.findById(appointment.patient);

    // 👇 EMAIL ON ACCEPT
    if (action === 'accepted' && patient) {
      await createTransporter().sendMail({
        from: `"MindBridge" <${process.env.EMAIL_USER}>`,
        to: patient.email,
        subject: 'Appointment Accepted — Payment Required - MindBridge',
        html: `
      <div style="font-family:Arial;padding:20px">
        <h2 style="color:#0d7377;">Appointment Accepted ✅</h2>

        <p>Hi <b>${patient.fullName}</b>,</p>

        <p>Your appointment request has been <b>accepted</b>. Please complete payment from your patient dashboard within the payment deadline to confirm the appointment.</p>

        <h3>Details:</h3>
        <ul>
          <li><b>Date:</b> ${appointment.date}</li>
          <li><b>Time:</b> ${appointment.timeSlot}</li>
          <li><b>Mode:</b> ${appointment.consultationMode}</li>
          ${appointment.consultationMode === 'online'
            ? `<li><b>Online meeting:</b> after payment, a "Join Meeting" button appears on your dashboard 10 minutes before the appointment.</li>`
            : ''}
        </ul>

        <p>Thank you for using MindBridge 💙</p>
      </div>
    `
      });
    }

    // 👇 EMAIL ON REJECT
    if (action === 'rejected' && patient) {
      await createTransporter().sendMail({
        from: `"MindBridge" <${process.env.EMAIL_USER}>`,
        to: patient.email,
        subject: 'Appointment Rejected - MindBridge',
        html: `
      <div style="font-family:Arial;padding:20px">
        <h2 style="color:#dc3545;">Appointment Rejected ❌</h2>

        <p>Hi <b>${patient.fullName}</b>,</p>

        <p>Your appointment has been rejected by the psychiatrist.</p>

        <h3>Reason:</h3>
        <p style="background:#fff0f0;padding:10px;border-radius:8px;">
          ${rejectionReason || 'No reason provided'}
        </p>

        <p>Please book another available slot.</p>
      </div>
    `
      });
    }

    res.json({ success: true, message: `Appointment ${action} successfully!`, appointment });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});
router.put('/:id/complete', async (req, res) => {
  try {
    const decoded = getUser(req);
    if (!decoded) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const appointment = await Appointment.findById(req.params.id);

    if (!appointment)
      return res.status(404).json({ success: false, message: 'Appointment not found' });

    // only psychiatrist can mark complete
    if (appointment.psychiatrist.toString() !== decoded.id)
      return res.status(403).json({ success: false, message: 'Not authorized' });

    // only accepted appointments can be completed
    if (appointment.status !== 'accepted' || !['paid', 'not_required', undefined].includes(appointment.paymentStatus))
      return res.status(400).json({
        success: false,
        message: appointment.status === 'completed'
          ? 'Appointment is already completed'
          : 'Only accepted appointments can be marked as completed'
      });

    // cannot complete before the appointment time has passed
    if (!hasAppointmentPassed(appointment.date, appointment.timeSlot))
      return res.status(400).json({
        success: false,
        message: `You can mark this appointment as completed only after it ends (${appointment.date}, ${appointment.timeSlot}).`
      });

    appointment.status = 'completed';
    await appointment.save();

    res.json({ success: true, message: 'Appointment marked as completed', appointment });

  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});
router.post('/:id/prescription', async (req, res) => {
  try {
    const decoded = getUser(req);
    if (!decoded) return res.status(401).json({ message: 'Not authenticated' });

    const appointment = await Appointment.findById(req.params.id);

    if (!appointment)
      return res.status(404).json({ message: 'Appointment not found' });

    if (appointment.status !== 'completed')
      return res.status(400).json({ message: 'Complete appointment first' });

    if (appointment.psychiatrist.toString() !== decoded.id)
      return res.status(403).json({ message: 'Not authorized' });

    const { diagnosis, medicines, notes, medicineList, tests } = req.body;

    // Clean the structured medicine rows (name is required per row)
    const cleanList = Array.isArray(medicineList)
      ? medicineList
          .map(m => {
            const sch = m.schedule || {};
            const schedule = {
              morning: String(sch.morning || '').trim(),
              afternoon: String(sch.afternoon || '').trim(),
              night: String(sch.night || '').trim()
            };
            // readable text version, only the timings the doctor filled in
            const timingText = [
              schedule.morning && 'Morning: ' + schedule.morning,
              schedule.afternoon && 'Afternoon: ' + schedule.afternoon,
              schedule.night && 'Night: ' + schedule.night
            ].filter(Boolean).join(', ');
            return {
              name: (m.name || '').trim(),
              dosage: (m.dosage || '').trim(),
              timing: timingText || (m.timing || '').trim(),
              schedule,
              duration: (m.duration || '').trim()
            };
          })
          .filter(m => m.name)
      : [];
    const cleanTests = Array.isArray(tests)
      ? tests.map(t => String(t).trim()).filter(Boolean)
      : [];

    // Keep the old "medicines" text field filled so older screens still work
    const medicinesText = cleanList.length
      ? cleanList.map(m => [m.name, m.dosage, m.timing, m.duration].filter(Boolean).join(' - ')).join('\n')
      : (medicines || '');

    if (!diagnosis || !medicinesText)
      return res.status(400).json({ message: 'Diagnosis and at least one medicine are required' });

    const prescription = new Prescription({
      appointment: appointment._id,
      patient: appointment.patient,
      psychiatrist: appointment.psychiatrist,
      diagnosis,
      medicines: medicinesText,
      medicineList: cleanList,
      tests: cleanTests,
      notes
    });

    await prescription.save();

    res.json({ success: true, message: 'Prescription created', prescription });

  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});
router.get('/prescriptions/patient', async (req, res) => {
  try {
    const decoded = getUser(req);
    if (!decoded) return res.status(401).json({ message: 'Not authenticated' });

    const prescriptions = await Prescription.find({ patient: decoded.id, hiddenByPatient: { $ne: true } })
      .populate('psychiatrist', 'fullName specialization qualification experience licenseNumber phone clinicAddress')
      .populate('patient', 'fullName age gender phone')
      .populate('appointment', 'date timeSlot')
      .sort({ createdAt: -1 });

    res.json({ success: true, prescriptions });

  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});
router.delete('/prescriptions/:id', async (req, res) => {
  try {
    const decoded = getUser(req);
    if (!decoded) return res.status(401).json({ success: false, message: 'Not authenticated' });

    const prescription = await Prescription.findById(req.params.id);
    if (!prescription)
      return res.status(404).json({ success: false, message: 'Prescription not found' });

    if (prescription.patient.toString() !== decoded.id)
      return res.status(403).json({ success: false, message: 'Not authorized' });

    // only hide it from the patient's list; the doctor's record stays
    prescription.hiddenByPatient = true;
    await prescription.save();

    res.json({ success: true, message: 'Prescription removed' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});
// Join the online consultation. Checked on the server: right user, accepted, paid, and inside the allowed time window.
router.get('/:id/meeting', async (req, res) => {
  try {
    const decoded = getUser(req);
    if (!decoded) return res.status(401).json({ success: false, message: 'Please log in again' });

    const a = await Appointment.findById(req.params.id);
    if (!a) return res.status(404).json({ success: false, message: 'Appointment not found' });

    const isPsy = a.psychiatrist.toString() === decoded.id;
    const isPatient = a.patient.toString() === decoded.id;
    if (!isPsy && !isPatient)
      return res.status(403).json({ success: false, message: 'You are not part of this appointment' });

    if (a.consultationMode !== 'online')
      return res.status(400).json({ success: false, message: 'This is an in-person appointment' });
    if (a.status !== 'accepted' || !['paid', 'not_required', undefined].includes(a.paymentStatus))
      return res.status(400).json({ success: false, message: 'Meeting is available only for accepted and paid appointments' });

    const state = meetingState(a);
    const w = slotWindow(a.date, a.timeSlot);
    if (state === 'ended')
      return res.status(403).json({ success: false, state, message: 'This meeting has ended.' });
    if (state === 'early')
      return res.status(403).json({
        success: false, state,
        opensAt: new Date(w.start.getTime() - EARLY_MIN * 60000).toISOString(),
        message: `The meeting room opens ${EARLY_MIN} minutes before the appointment (${a.date}, ${a.timeSlot}).`
      });

    const user = await User.findById(decoded.id).select('fullName email');
    const name = isPsy ? `Dr. ${a.psychiatristName}` : a.patientName;
    const info = buildJoinInfo(a, { userId: decoded.id, name, email: user && user.email, isModerator: isPsy });

    res.json({ success: true, role: isPsy ? 'psychiatrist' : 'patient', otherName: isPsy ? a.patientName : `Dr. ${a.psychiatristName}`, ...info });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
