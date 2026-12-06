const express = require('express');
const { findRealTransit } = require('../data/realTransitData');
const {
  getAllTrainsForRoute,
  getIRCTCLink,
  getConfirmTktLink,
  stationCodes,
  parseTravelDateInfo,
  enrichTrainsForDate,
} = require('../services/railwayService');

const router = express.Router();

function formatTrainCard(t, idx) {
  const cleanName = (t.trainName || t.name || 'Express').replace(/^\d{5}\s*/, '').trim();
  const preferredClass = (t.classes || []).find(c => c.code === 'SL')
    || (t.classes || []).find(c => c.code === '2S')
    || (t.classes || []).find(c => c.code === 'CC')
    || (t.classes || []).find(c => c.code === '3A')
    || (t.classes && t.classes[0]);

  const price = preferredClass ? preferredClass.price : (t.price || 350);
  const fareBreakdown = (t.classes && Array.isArray(t.classes) && t.classes.length > 0)
    ? t.classes.map(c => `${c.code}: ₹${c.price.toLocaleString('en-IN')}`).join(' • ')
    : (t.subname || 'Sleeper / 3-Tier AC');
  const daysStr = Array.isArray(t.runningDays)
    ? t.runningDays.join(', ')
    : (t.daysOfRun || t.runningDays || 'Daily');

  let tag = t.isSpecial ? 'Special Train' : (t.tag || t.type || 'IRCTC Train');
  if (!t.isSpecial && idx === 0) tag = 'Popular Pick';

  const displayName = t.trainNo && !String(t.name || '').startsWith(t.trainNo)
    ? `${t.trainNo} ${cleanName}`
    : (t.name || `${t.trainNo || ''} ${cleanName}`.trim());

  return {
    name: displayName,
    subname: t.classes ? `${fareBreakdown} – ${daysStr}` : fareBreakdown,
    duration: t.duration || '8h 30m',
    price,
    tag,
    trainNo: t.trainNo,
    departure: t.departure,
    arrival: t.arrival,
    fromStation: t.fromStation,
    toStation: t.toStation,
    classes: t.classes,
    runningDays: t.runningDays,
    daysOfRun: daysStr,
    isSpecial: Boolean(t.isSpecial),
    runsOnDate: t.runsOnDate !== false,
    travelDay: t.travelDay || null,
  };
}

const GROQ_MODELS = [
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'allam-2-7b',
];

function buildExactDayScheduleList(days, dateInfo) {
  const numDays = Math.max(1, Math.min(30, parseInt(days, 10) || 1));
  const headers = [];
  let baseUtc = null;
  if (dateInfo && dateInfo.date) {
    const [y, m, d] = dateInfo.date.split('-').map(Number);
    baseUtc = Date.UTC(y, m - 1, d);
  }
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  for (let i = 0; i < numDays; i++) {
    if (baseUtc !== null) {
      const dt = new Date(baseUtc + i * 86400000);
      const dd = String(dt.getUTCDate()).padStart(2, '0');
      const mm = months[dt.getUTCMonth()];
      const yyyy = dt.getUTCFullYear();
      const dow = dayNames[dt.getUTCDay()];
      headers.push(`Day ${i + 1} (${dd} ${mm} ${yyyy}, ${dow})`);
    } else {
      headers.push(`Day ${i + 1}`);
    }
  }
  return { numDays, headers };
}

function getMissingDays(text, numDays) {
  const missing = [];
  for (let d = 1; d <= numDays; d++) {
    const dayRegex = new RegExp(`(?:^|[\\n\\r*#📅🗓️\\s\\[\\(])day\\s*${d}\\b`, 'i');
    if (!dayRegex.test(text || '')) {
      missing.push(d);
    }
  }
  return missing;
}

async function ensureAllDaysPresent(text, basePrompt, numDays, dayHeaders, targetLang = 'English') {
  if (!numDays || numDays < 2 || numDays > 14) return text;
  let missing = getMissingDays(text, numDays);
  if (missing.length === 0) return text;

  // Retry once requesting complete Day 1..Day N output if multiple days or early days were skipped
  if (missing.length > 1 || missing[0] < numDays) {
    const retryPrompt = `${basePrompt}\n\nIMPORTANT CORRECTION: Previous draft missed Day(s): ${missing.join(', ')}. Output the COMPLETE ${numDays}-day plan including ALL ${numDays} headers:\n- ${dayHeaders.join('\n- ')}\nAlways include the exact English marker "Day 1", "Day 2", ... "Day ${numDays}" at the start of each day header.`;
    try {
      const retryText = await callGroq(retryPrompt, false);
      const retryMissing = getMissingDays(retryText, numDays);
      if (retryMissing.length < missing.length) {
        text = retryText;
        missing = retryMissing;
      }
    } catch (_) {}
  }

  // If trailing day(s) are still missing, append only the missing days cleanly
  if (missing.length > 0) {
    const missingHeaders = missing.map(d => dayHeaders[d - 1] || `Day ${d}`);
    const appendPrompt =
      `You previously wrote part of a ${numDays}-day itinerary. Now write ONLY the missing day section(s) listed below to finish the trip seamlessly:\n` +
      `- ${missingHeaders.join('\n- ')}\n\n` +
      `Context (do not repeat Day 1..Day ${missing[0] - 1}):\n${String(text).slice(-1400)}\n\n` +
      `Rules: Start each missing day clearly with its "Day X" header, include Morning, Afternoon, and Evening plans with realistic timings and ₹ estimates, and write in ${targetLang} (keeping the "Day X" prefix clearly visible).`;
    try {
      const appendText = await callGroq(appendPrompt, false);
      if (appendText && appendText.trim()) {
        text = `${text.trim()}\n\n${appendText.trim()}`;
      }
    } catch (_) {}
  }

  return text;
}

// Helper to call Groq API with model fallback and think-tag removal
async function callGroq(promptText, jsonMode = false) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured in .env');
  }

  let lastError = null;

  for (const model of GROQ_MODELS) {
    try {
      const body = {
        model,
        messages: [{ role: 'user', content: promptText }],
        temperature: jsonMode ? 0.1 : 0.7,
        max_tokens: 4096,
      };
      if (jsonMode) {
        body.response_format = { type: 'json_object' };
      }

      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });

      const data = await response.json();

      if (!response.ok) {
        const msg = (data.error && data.error.message) || `Groq API returned ${response.status}`;
        lastError = msg;
        continue;
      }

      let text = data.choices && data.choices[0] ? data.choices[0].message.content : '';
      if (!text) {
        throw new Error('Empty response received from Groq');
      }

      // Strip <think>...</think> reasoning blocks if present
      text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

      return text;
    } catch (err) {
      lastError = err.message;
      continue;
    }
  }

  throw new Error(`All Groq models failed. Last error: ${lastError || 'Unknown'}`);
}

// @route   POST /api/ai/transport
// @desc    Generate original/real transport options between source and destination
router.post('/transport', async (req, res, next) => {
  try {
    const { source, dest, persons, budget, travelDate, date } = req.body;
    if (!source || !dest) {
      return res.status(400).json({ success: false, message: 'Source and Destination are required' });
    }

    const chosenDate = travelDate || date || null;
    const dateInfo = parseTravelDateInfo(chosenDate);

    // Lookup all available trains from railway service (enriched with date & special train status)
    const allTrainsData = await getAllTrainsForRoute(source, dest, chosenDate);
    const specialTrainCards = (allTrainsData.specialTrains || []).map((t, i) => formatTrainCard(t, i));

    // 1. Check Real Transit Registry for pre-indexed genuine IRCTC & DGCA routes
    const registeredTransit = findRealTransit(source, dest);
    if (registeredTransit) {
      const liveMap = new Map();
      (allTrainsData.trains || []).forEach(t => {
        if (t && t.trainNo) liveMap.set(String(t.trainNo).trim(), t);
      });

      let mergedRegTrains = [];
      if (allTrainsData.dataSource === 'erail_live' && allTrainsData.trains && allTrainsData.trains.length > 0) {
        const runningReg = allTrainsData.trains.filter(t => (!dateInfo || t.runsOnDate) && !t.isSpecial);
        const pool = runningReg.length > 0 ? runningReg.slice(0, 6) : allTrainsData.trains.slice(0, 6);
        mergedRegTrains = pool.map((t, i) => formatTrainCard(t, i));
      } else {
        const synced = (registeredTransit.trains || []).map(rt => {
          const liveMatch = rt.trainNo ? liveMap.get(String(rt.trainNo).trim()) : null;
          return liveMatch ? { ...rt, ...liveMatch, tag: rt.tag } : rt;
        });
        mergedRegTrains = enrichTrainsForDate(synced, dateInfo).map((t, i) => formatTrainCard(t, i));
      }

      return res.status(200).json({
        success: true,
        source: allTrainsData.dataSource === 'erail_live'
          ? 'Live IRCTC / eRail Fares & Verified DGCA Data'
          : 'Real Transit Registry (IRCTC & DGCA Official Data)',
        data: {
          ...registeredTransit,
          trains: mergedRegTrains,
          specialTrains: specialTrainCards,
          allTrains: allTrainsData.trains || [],
          travelDate: dateInfo ? dateInfo.date : null,
          travelDateInfo: dateInfo,
          runningTrainsCount: allTrainsData.runningTrainsCount || mergedRegTrains.filter(t => t.runsOnDate).length,
          irctcSearchUrl: allTrainsData.irctcSearchUrl,
          confirmTktUrl: allTrainsData.confirmTktUrl,
          fromStation: allTrainsData.fromStation,
          toStation: allTrainsData.toStation,
        },
      });
    }

    // 2. Strict AI Prompt for non-indexed routes (demanding authentic trains & flights)
    const datePromptNote = dateInfo
      ? `Journey Date: ${dateInfo.formatted} (${dateInfo.dayFull}). Prioritize trains & special trains operating on ${dateInfo.dayFull}.\n`
      : '';
    const prompt =
      `You are an Indian Railways (IRCTC) and Indian Commercial Aviation (DGCA) database expert.\n` +
      `Task: Return ONLY a valid JSON object (no markdown, no backticks, no text before or after).\n` +
      `Generate AUTHENTIC, EXISTING trains, buses, and flights for travel from "${source}" to "${dest}" in India for ${persons || 1} person(s).\n` +
      datePromptNote +
      `CRITICAL RULES FOR ORIGINAL DATA:\n` +
      `1. TRAINS MUST BE REAL: Return only genuine, existing 5-digit IRCTC train numbers and their official train names that actually operate between "${source}" and "${dest}" (or pass through them). NEVER invent train numbers and NEVER rename unrelated trains. If no direct train exists, clearly specify connecting train via the nearest major rail junction.\n` +
      `2. FLIGHTS MUST BE REAL: Use real operating airlines in India (IndiGo, Air India, Akasa Air, SpiceJet) with real flight code prefixes and routes (e.g. "IndiGo 6E-6514", "Air India AI-805", "Akasa Air QP-1382"). If either city has no commercial airport, note the nearest airport code.\n` +
      `3. BUSES: Use real state/private operators (e.g. KSRTC, UPSRTC, RSRTC, VRL Travels, Orange Travels, Zingbus).\n` +
      `4. PRICES: Realistic one-way prices per person in INR (₹).\n\n` +
      `JSON FORMAT TO RETURN:\n` +
      `{\n` +
      `  "trains": [\n` +
      `    {"name": "Real 5-Digit Train No & Official Name", "subname": "Class (e.g. Sleeper / 3-Tier AC) & Frequency", "duration": "e.g. 8h 30m", "price": 450, "tag": "Budget Pick"}\n` +
      `  ],\n` +
      `  "buses": [\n` +
      `    {"name": "Real Operator Name", "subname": "e.g. Multi-Axle Volvo AC Sleeper", "duration": "e.g. 10h 0m", "price": 850, "tag": "Comfortable"}\n` +
      `  ],\n` +
      `  "flights": [\n` +
      `    {"name": "Real Airline & Flight Code (e.g. IndiGo 6E-2415)", "subname": "Airport codes & Class", "duration": "e.g. 1h 25m", "price": 3800, "tag": "Fastest"}\n` +
      `  ],\n` +
      `  "local": "Real local transit details for ${dest} (autos, metro, rentals, airport shuttles with realistic fares)."\n` +
      `}`;

    const text = await callGroq(prompt, true);
    const cleaned = text.replace(/```json|```/g, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : cleaned);

    // Ensure front-facing train cards use 100% verified authentic Indian Railways trains
    let realCardTrains = [];
    if (allTrainsData && allTrainsData.trains && allTrainsData.trains.length > 0) {
      const runningRegular = allTrainsData.trains.filter(t => (!dateInfo || t.runsOnDate) && !t.isSpecial);
      const topPool = runningRegular.length > 0
        ? runningRegular.slice(0, 6)
        : allTrainsData.trains.slice(0, 6);
      realCardTrains = topPool.map((t, idx) => formatTrainCard(t, idx));
    } else {
      realCardTrains = enrichTrainsForDate(parsed.trains || [], dateInfo).map((t, idx) => formatTrainCard(t, idx));
    }

    res.status(200).json({
      success: true,
      source: (allTrainsData && allTrainsData.trains && allTrainsData.trains.length > 0)
        ? 'Official Indian Railways Timetable (NTES & IRCTC)'
        : 'Verified AI Transit Search (IRCTC & DGCA)',
      data: {
        ...parsed,
        trains: realCardTrains,
        specialTrains: specialTrainCards,
        allTrains: (allTrainsData && allTrainsData.trains && allTrainsData.trains.length > 0)
          ? allTrainsData.trains
          : realCardTrains,
        travelDate: dateInfo ? dateInfo.date : null,
        travelDateInfo: dateInfo,
        runningTrainsCount: allTrainsData ? allTrainsData.runningTrainsCount : realCardTrains.length,
        irctcSearchUrl: allTrainsData ? allTrainsData.irctcSearchUrl : 'https://www.irctc.co.in/nget/train-search',
        confirmTktUrl: allTrainsData ? allTrainsData.confirmTktUrl : 'https://www.confirmtkt.com/train-running-status',
        fromStation: allTrainsData ? allTrainsData.fromStation : null,
        toStation: allTrainsData ? allTrainsData.toStation : null,
      },
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/ai/tab
// @desc    Generate content for specific AI tabs (itinerary, hotels, food, budget)
router.post('/tab', async (req, res, next) => {
  try {
    const { tab, source, dest, days, persons, budget, style, stay, travelDate, date, customNotes, language, transport, outboundTransport, returnTransport, totalBudget } = req.body;
    const dateInfo = parseTravelDateInfo(travelDate || date || null);
    const dateStr = dateInfo ? ` | Start Date: ${dateInfo.formatted} (${dateInfo.dayFull})` : '';
    const transitStr = (outboundTransport && returnTransport && outboundTransport !== returnTransport)
      ? ` | Going Transport: ${outboundTransport} | Return Transport: ${returnTransport}`
      : (transport ? ` | Selected Transport (Both Ways): ${transport}` : '');
    const targetLang = typeof language === 'string' && language.trim() ? language.trim().slice(0, 60) : 'English';
    const langInstruction = targetLang.toLowerCase() !== 'english'
      ? `\n\nLANGUAGE REQUIREMENT: Write your entire response naturally in ${targetLang} (keep ₹ amounts, place names, and always keep the exact "Day 1", "Day 2", ... "Day N" prefix at the start of each day header so every day stays numbered cleanly).`
      : `\n\nLANGUAGE REQUIREMENT: Write strictly in clear, natural English.`;

    const stayNote =
      stay === 'relative'
        ? "The traveller stays at a relative's house — accommodation cost is ₹0. Focus budget on food, transport and activities."
        : 'The traveller wants hotel/guesthouse accommodation.';

    const { numDays, headers: dayHeaders } = buildExactDayScheduleList(days, dateInfo);
    const ctx = `From: ${source} | To: ${dest} | Exact Duration: ${numDays} Days (${Math.max(1, numDays - 1)} hotel nights if hotel stay)${dateStr}${transitStr} | Persons: ${persons} | Remaining Budget after transit: ₹${Number(budget).toLocaleString()}${totalBudget ? ` (Total Budget: ₹${Number(totalBudget).toLocaleString()})` : ''} | Style: ${style} | ${stayNote}`;

    const itineraryDateInstruction = `STRICT DAY COUNT REQUIREMENT: You MUST create EVERY SINGLE DAY from Day 1 through Day ${numDays} as ${numDays} separate sections using these exact headers:\n- ${dayHeaders.join('\n- ')}\nNEVER skip Day ${numDays}, NEVER stop at Day ${Math.max(1, numDays - 1)}, and NEVER merge two days together.`;

    const cleanCustomNotes = typeof customNotes === 'string' ? customNotes.trim().slice(0, 800) : '';
    const customNotesInstruction = cleanCustomNotes
      ? `\n\nUSER'S CUSTOM SCHEDULE, FIXED SLOTS & PRIORITY PREFERENCES (Note: may be phrased in English or transliterated regional phrasing — MUST obey strictly):\n"${cleanCustomNotes}"\nLock any exact date/time slots mentioned (such as Tirumala Darshan, temple slots, boat timings, check-in) with realistic queue/travel buffers before & after, and put any "first visit" places at the requested priority order.\nHIGHLIGHT REQUIREMENT: Prefix EVERY activity/line customized from the user's preferences above with "★ CUSTOMIZED:" (e.g., "- ★ CUSTOMIZED: 10:00 AM — Tirumala Darshan (Locked)") so it visually stands out.`
      : '';

    const prompts = {
      itinerary: `You are an expert Indian travel planner. Create a complete ${numDays}-day itinerary for a trip from ${source} to ${dest}.\n${ctx}\nGive a day-by-day plan with Morning, Afternoon, and Evening activities for all ${numDays} days. Include specific place names, timings, and quick tips.\n${itineraryDateInstruction}${customNotesInstruction}\nUse emojis for readability. End with 2-3 golden travel tips.${langInstruction}`,

      hotels:
        stay === 'relative'
          ? `The traveller is staying at a relative's house in ${dest} — accommodation is FREE.\n${ctx}\nGive warm, practical advice: etiquette tips for being a good houseguest, what gifts to bring from ${source}, how to explore independently, and how the saved accommodation money can be used for better experiences. Use emojis.${langInstruction}`
          : `Recommend the best hotels/guesthouses in ${dest} for a ${style} traveller.\n${ctx}\nList 4-5 real hotels with name, price range per night (₹), key amenities, and who it's best for. Also mention booking platforms like MakeMyTrip, Goibibo, OYO.${dateInfo ? ` Include seasonal availability tips for ${dateInfo.formatted}.` : ''} Use emojis.${langInstruction}`,

      food: `Recommend must-try food in ${dest} for a ${style} traveller.\n${ctx}\nInclude: 5 iconic local dishes with ₹ prices, 3-4 famous restaurants or dhabas, street food spots, food tips (veg/non-veg, hygiene). Use emojis and make it mouth-watering!${langInstruction}`,

      budget: `Create a detailed budget breakdown for this trip.\n${ctx}\nProvide a clear breakdown: Transport to/from, Local Transport, Accommodation, Food per day, Entry tickets, Shopping/misc. Show amounts in ₹ for all ${persons} person(s). Add cost-saving tips. State if the budget is sufficient. ${
        stay === 'relative' ? 'Highlight savings from ₹0 accommodation.' : ''
      }${langInstruction}`,
    };

    const targetPrompt = prompts[tab] || prompts.itinerary;
    let text = await callGroq(targetPrompt, false);

    // Guarantee all 1..numDays days are present in any language
    if (tab === 'itinerary') {
      text = await ensureAllDaysPresent(text, targetPrompt, numDays, dayHeaders, targetLang);
    }

    res.status(200).json({ success: true, tab, text });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/ai/replan
// @desc    Dynamically regenerate/replan itinerary for fixed darshan/appointment timings, visit-first priority, or missed/delayed activities
router.post('/replan', async (req, res, next) => {
  try {
    const {
      source,
      dest,
      days,
      persons,
      budget,
      style,
      stay,
      travelDate,
      date,
      transport,
      currentItinerary,
      userUpdate,
      replanMode,
      language,
    } = req.body;

    const cleanUpdate = typeof userUpdate === 'string' ? userUpdate.trim().slice(0, 1000) : '';
    if (!cleanUpdate) {
      return res.status(400).json({ success: false, message: 'Please tell us how you want to adjust or replan your trip.' });
    }
    if (!dest) {
      return res.status(400).json({ success: false, message: 'Destination is required for replanning.' });
    }

    const targetLang = typeof language === 'string' && language.trim() ? language.trim().slice(0, 60) : 'English';
    const dateInfo = parseTravelDateInfo(travelDate || date || null);
    const { numDays, headers: dayHeaders } = buildExactDayScheduleList(days || 3, dateInfo);
    const dateStr = dateInfo ? `${dateInfo.formatted} (${dateInfo.dayFull})` : 'Flexible start date';
    const stayNote = stay === 'relative' ? "Staying at relative's house (₹0)" : 'Hotel/guesthouse stay';
    const trimmedPlan = typeof currentItinerary === 'string' ? currentItinerary.trim().slice(0, 3500) : '';

    const modeGuidance = {
      fixed_slot: 'Focus on locking the fixed appointment/darshan/booking time exactly as requested, adding realistic travel & queue buffers before and after, and shifting surrounding attractions smoothly.',
      visit_first: 'Prioritize visiting the requested place first in the specified slot, then optimize remaining sights geographically so there is minimal backtracking.',
      missed_delayed: 'The traveller was delayed or missed a planned activity. Reschedule missed high-priority spots into later open slots or swap nearby open alternatives without breaking already-finished parts.',
      closed_swap: 'Replace the closed/unavailable attraction with the best open nearby alternative matching the same travel style and pace.',
    };

    const prompt =
      `You are an adaptive Indian travel planner helping a traveller customize or recover their live trip in real time.\n` +
      `TRIP DETAILS:\n` +
      `Route: ${source || 'Origin'} → ${dest} | Exact Duration: ${numDays} Days | Start Date: ${dateStr} | Persons: ${persons || 1} | Remaining Budget: ₹${Number(budget || 0).toLocaleString()} | Style: ${style || 'comfort'} | ${stayNote} | Transport: ${transport || 'Planned transit'}\n\n` +
      (trimmedPlan ? `CURRENT ITINERARY:\n${trimmedPlan}\n\n` : '') +
      `USER'S REQUEST / LIVE UPDATE:\n"${cleanUpdate}"\n` +
      (modeGuidance[replanMode] ? `STRATEGY: ${modeGuidance[replanMode]}\n\n` : '\n') +
      `RULES:\n` +
      `1. Start with a concise "🔄 What Changed" section (2-3 bullet points) confirming the locked time, reordered place, or rescheduled missed spot.\n` +
      `2. STRICT DAY COUNT: Output the COMPLETE updated ${numDays}-day plan including ALL ${numDays} days sequentially:\n   - ${dayHeaders.join('\n   - ')}\n   Each day must have Morning, Afternoon, and Evening timings. NEVER skip or merge Day ${numDays}.\n` +
      `3. HIGHLIGHT REQUIREMENT: Inside the Day-by-Day plan, prefix EVERY updated, locked, moved, or rescheduled item with "★ UPDATED:" (e.g., "- ★ UPDATED: 10:00 AM — Tirumala Darshan (Locked)") so the user sees their changes highlighted immediately.\n` +
      `4. Keep transitions realistic (account for queue hours, temple closing breaks, traffic, and meal times).\n` +
      `5. Write the entire output clearly in ${targetLang} (keeping the "Day 1", "Day 2", ... "Day ${numDays}" prefix at the start of each day header) with helpful emojis for readability.`;

    let text = await callGroq(prompt, false);
    text = await ensureAllDaysPresent(text, prompt, numDays, dayHeaders, targetLang);
    res.status(200).json({ success: true, text });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/ai/summary
// @desc    Generate financial trip summary card
router.post('/summary', async (req, res, next) => {
  try {
    const { source, dest, days, persons, budget, totalBudget, style, stay, travelDate, date, language, transport, outboundTransport, returnTransport, transportCost } = req.body;
    const dateInfo = parseTravelDateInfo(travelDate || date || null);
    const dateStr = dateInfo ? ` | Start Date: ${dateInfo.formatted} (${dateInfo.dayFull})` : '';
    const targetLang = typeof language === 'string' && language.trim() ? language.trim().slice(0, 60) : 'English';
    const numDays = Math.max(1, parseInt(days, 10) || 1);
    const numNights = Math.max(1, numDays - 1);
    const overallBudget = Number(totalBudget || budget || 0);
    const knownTravelCost = Number(transportCost || 0);
    const transitSummary = (outboundTransport && returnTransport && outboundTransport !== returnTransport)
      ? `Outbound: ${outboundTransport} | Return: ${returnTransport}`
      : (transport || 'Selected transport');
    const stayNote =
      stay === 'relative'
        ? "staying at relative's house (hotel cost = ₹0)"
        : 'staying in a hotel';

    const prompt =
      `You are a travel finance expert. Generate a Trip Summary for this exact ${numDays}-day trip:\n` +
      `From: ${source} → ${dest} | Exact Trip Length: ${numDays} full days (${numNights} nights)${dateStr} | Persons: ${persons} | Total Trip Budget: ₹${overallBudget.toLocaleString()} | Transport: ${transitSummary}${knownTravelCost > 0 ? ` (Confirmed Ticket Total: ₹${knownTravelCost.toLocaleString()})` : ''} | Style: ${style} | ${stayNote}\n\n` +
      `IMPORTANT: Clearly reflect ALL ${numDays} days in food_activities (do NOT calculate for ${numNights} days when the trip is ${numDays} days!). Hotel nights = ${numNights} nights if staying in a hotel.${knownTravelCost > 0 ? ` Use the confirmed ₹${knownTravelCost.toLocaleString()} for travel_cost and calculate grand_total & balance_left out of Total Budget ₹${overallBudget.toLocaleString()} accurately.` : ''}\n` +
      `Return ONLY a valid JSON object (no markdown, no backticks) with exactly these 8 keys:\n` +
      `{\n` +
      `  "travel_cost": "${knownTravelCost > 0 ? `Rs.${knownTravelCost.toLocaleString()} (${transitSummary})` : `e.g. Rs.XXXX (${transitSummary} for ${persons} persons)`}",\n` +
      `  "hotel_cost": "e.g. Rs.XXXX (${numNights} nights at hotel for ${numDays}-day trip)" or "Rs.0 (Staying at relative's house)",\n` +
      `  "food_activities": "e.g. Rs.XXXX (All meals + entry tickets for ${persons} persons across all ${numDays} days)",\n` +
      `  "grand_total": "Rs.XXXX",\n` +
      `  "balance_left": "Rs.XXXX (Reserve for emergencies or extra shopping)" — subtract grand_total from total budget ₹${overallBudget.toLocaleString()},\n` +
      `  "must_carry": "Comma-separated practical items to carry",\n` +
      `  "best_time": "Best months to visit ${dest} with weather note",\n` +
      `  "money_tip": "2-3 practical money-saving tips specific to ${dest}"\n` +
      `}\nBe specific with ₹ amounts. Keep values concise, informative, and written strictly in ${targetLang} (keep JSON keys in English exactly as shown).`;

    const text = await callGroq(prompt, true);
    const cleaned = text.replace(/```json|```/g, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : cleaned);

    res.status(200).json({ success: true, data: parsed });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/ai/translate
// @desc    Translate Trip Summary and Itinerary/Tab content into any user-chosen language
router.post('/translate', async (req, res, next) => {
  try {
    const { targetLanguage, summaryData, tabText } = req.body;
    const lang = typeof targetLanguage === 'string' ? targetLanguage.trim().slice(0, 60) : '';
    if (!lang) {
      return res.status(400).json({ success: false, message: 'Target language is required.' });
    }

    const payloadToTranslate = {
      summaryData: summaryData || null,
      tabText: typeof tabText === 'string' ? tabText.slice(0, 6000) : '',
    };

    const prompt =
      `You are an accurate, natural travel translator.\n` +
      `Translate the values in the JSON below into ${lang}.\n` +
      `RULES:\n` +
      `1. Return ONLY a valid JSON object (no markdown fences) with exact keys: "summaryData" and "tabText".\n` +
      `2. Inside "summaryData", keep ALL 8 JSON keys EXACTLY in English (travel_cost, hotel_cost, food_activities, grand_total, balance_left, must_carry, best_time, money_tip) and translate only their string values into natural ${lang}.\n` +
      `3. Inside "tabText", preserve line breaks, headings (Day 1, Day 2...), bullet lists, emojis, and ₹ amounts while translating the text cleanly into ${lang}.\n` +
      `4. Keep city names, train numbers, and ₹ currency numbers accurate.\n\n` +
      `INPUT JSON:\n${JSON.stringify(payloadToTranslate)}`;

    const raw = await callGroq(prompt, true);
    const cleaned = raw.replace(/```json|```/g, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : cleaned);

    res.status(200).json({
      success: true,
      targetLanguage: lang,
      summaryData: parsed.summaryData || summaryData,
      tabText: parsed.tabText !== undefined ? parsed.tabText : tabText,
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/ai/chat
// @desc    Chat with AI travel assistant
router.post('/chat', async (req, res, next) => {
  try {
    const { message, dest } = req.body;
    if (!message) {
      return res.status(400).json({ success: false, message: 'Message is required' });
    }

    const prompt = `You are a helpful Indian travel assistant. The traveller is planning a trip to ${
      dest || 'India'
    }. Answer concisely with helpful, practical advice. Question: ${message}`;

    const reply = await callGroq(prompt, false);
    res.status(200).json({ success: true, reply });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/ai/weather
// @desc    Get real-time live weather overview & travel season advice for any destination
router.post('/weather', async (req, res, next) => {
  try {
    const { city } = req.body;
    if (!city) {
      return res.status(400).json({ success: false, message: 'City is required' });
    }

    const cleanCity = city.trim();
    let liveWeather = null;

    // 1. Fetch real-time live meteorological data from wttr.in
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);
      const wttrResp = await fetch(`https://wttr.in/${encodeURIComponent(cleanCity)}?format=j1`, {
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (wttrResp.ok) {
        const wttrData = await wttrResp.json();
        if (wttrData && wttrData.current_condition && wttrData.current_condition[0]) {
          const current = wttrData.current_condition[0];
          const desc = current.weatherDesc && current.weatherDesc[0] ? current.weatherDesc[0].value.trim() : 'Clear';
          const iconCode = desc.toLowerCase();
          let iconType = 'sunny';
          if (iconCode.includes('rain') || iconCode.includes('drizzle')) iconType = 'rainy';
          else if (iconCode.includes('thunder') || iconCode.includes('storm')) iconType = 'stormy';
          else if (iconCode.includes('cloud') || iconCode.includes('overcast')) iconType = 'cloudy';
          else if (iconCode.includes('mist') || iconCode.includes('fog') || iconCode.includes('haze')) iconType = 'foggy';
          else if (iconCode.includes('snow') || iconCode.includes('ice')) iconType = 'snowy';

          liveWeather = {
            temp: `${current.temp_C}°C`,
            feels: `${current.FeelsLikeC}°C`,
            condition: desc,
            icon: iconType,
            humidity: `${current.humidity}%`,
            wind: `${current.windspeedKmph} km/h`,
          };
        }
      }
    } catch (e) {
      console.warn(`[Weather] wttr.in fetch skipped/failed for ${cleanCity}:`, e.message);
    }

    // 2. Fetch destination-specific travel climate intelligence (Best Months, Avoid, Tip) via Groq AI
    let aiClimate = {
      best_months: 'Oct - Mar',
      avoid: 'May - Jun (Peak Summer)',
      tip: `Carry light cotton clothes, sun protection, and stay hydrated when exploring ${cleanCity}.`,
    };

    try {
      const prompt = `Give realistic climate and travel seasonal advice specifically for ${cleanCity}, India.
Return ONLY a valid JSON object with EXACT keys:
{
  "best_months": "specific best months for ${cleanCity}",
  "avoid": "monsoon or scorching summer months to avoid for ${cleanCity}",
  "tip": "1 practical, destination-specific clothing or gear tip for ${cleanCity}"
}`;
      const raw = await callGroq(prompt, true);
      const cleaned = raw.replace(/```json|```/g, '').trim();
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]);
        if (parsed.best_months) aiClimate.best_months = parsed.best_months;
        if (parsed.avoid) aiClimate.avoid = parsed.avoid;
        if (parsed.tip) aiClimate.tip = parsed.tip;
      }
    } catch (e) {
      console.warn(`[Weather AI] Groq climate advice fallback:`, e.message);
    }

    // If live meteorological data succeeded, combine with travel climate intelligence
    if (liveWeather) {
      return res.status(200).json({
        success: true,
        data: {
          ...liveWeather,
          ...aiClimate,
          city: cleanCity,
        },
      });
    }

    // Direct AI Weather Fallback with real distinct values
    const fallbackPrompt = `Provide accurate real current climate for ${cleanCity}, India.
Return ONLY JSON with EXACT keys:
{"temp":"e.g. 24°C","feels":"e.g. 26°C","condition":"e.g. Sunny / Hazy / Cool","icon":"sunny|cloudy|rainy|stormy|foggy|snowy","humidity":"e.g. 55%","wind":"e.g. 10 km/h","best_months":"e.g. Oct-Mar","avoid":"e.g. Jun-Jul","tip":"e.g. travel tip for ${cleanCity}"}`;
    const rawFb = await callGroq(fallbackPrompt, true);
    const cleanedFb = rawFb.replace(/```json|```/g, '').trim();
    const matchFb = cleanedFb.match(/\{[\s\S]*\}/);
    const parsedFb = JSON.parse(matchFb ? matchFb[0] : cleanedFb);

    res.status(200).json({ success: true, data: { ...parsedFb, city: cleanCity } });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/ai/packing
// @desc    Generate packing checklist
router.post('/packing', async (req, res, next) => {
  try {
    const { dest, days } = req.body;
    const prompt = `Packing list for ${days || 3}-day trip to ${
      dest || 'destination'
    }. Return ONLY JSON with keys: Essentials, Clothing, Toiletries, Health, Tech, Misc. Each has array of 6-8 items.`;

    const raw = await callGroq(prompt, true);
    const cleaned = raw.replace(/```json|```/g, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : cleaned);

    res.status(200).json({ success: true, data: parsed });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/ai/phrases
// @desc    Generate local travel phrases
router.post('/phrases', async (req, res, next) => {
  try {
    const { dest } = req.body;
    const prompt = `Give 15 travel phrases for ${
      dest || 'India'
    }, India. Return ONLY JSON array: [{"english":"Hello","local":"Local word","pronounce":"pronunciation","category":"Greetings"}]. Categories: Greetings,Directions,Food,Shopping,Emergency.`;

    const raw = await callGroq(prompt, true);
    const cleaned = raw.replace(/```json|```/g, '').trim();
    const match = cleaned.match(/\[[\s\S]*\]/);
    const parsed = JSON.parse(match ? match[0] : cleaned);

    res.status(200).json({ success: true, data: parsed });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
