// ─── SysEx codec, trig flags, plock parsing ──────────────────────────────────
// Depends on: ar-state.js, ar-constants.js

    function patternSlotName(n) {
      const bank = String.fromCharCode(65 + Math.floor(n / 16));
      const slot = String(1 + (n % 16)).padStart(2, '0');
      return bank + slot;
    }

    // ─── 7-bit ↔ 8-bit SysEx codec ─────────────────────────────────────────
    //
    // SysEx encodes 8-bit data in groups of 7 bytes → 8 sysex bytes:
    //   sysex byte 0:     MSB collector — bit (6-k) carries byte k's bit 7
    //   sysex bytes 1-7:  low 7 bits of each data byte
    //
    // Both encode and decode iterate in groups, using the same bit-position
    // expression  1 << (6 - k)  to map data byte k (0-6) to its MSB flag.

    function decodeSysex7to8(syx) {
      const dataStart = 10;
      const dataEnd   = syx.length - 5;
      const syxDatSz  = dataEnd - dataStart;
      if (syxDatSz <= 0) throw new Error('Empty payload');

      const raw = [];
      for (let i = 0; i < syxDatSz; ) {
        const msbs = syx[dataStart + i++];
        for (let k = 0; k < 7 && i < syxDatSz; k++, i++) {
          raw.push(syx[dataStart + i] | ((msbs & (1 << (6 - k))) ? 0x80 : 0));
        }
      }
      return new Uint8Array(raw);
    }

    function encodeSysex8to7(raw) {
      const out = [];
      let chksum = 0;

      for (let i = 0; i < raw.length; ) {
        let msbs = 0;
        const msbIdx = out.length;
        out.push(0);  // placeholder for MSB byte
        const groupEnd = Math.min(i + 7, raw.length);
        for (let k = 0; i < groupEnd; k++, i++) {
          if (raw[i] & 0x80) msbs |= (1 << (6 - k));
          out.push(raw[i] & 0x7F);
          chksum += (raw[i] & 0x7F);
        }
        out[msbIdx] = msbs;
        chksum += msbs;
      }

      return { data: new Uint8Array(out), checksum: chksum & 0x3FFF };
    }

    // ─── Dump validation ─────────────────────────────────────────────────────
    //
    // Frame layout: F0 00 20 3C 07 <dev> <id> <verHi> <verLo> <objNr>
    //               <encoded payload> <chkHi> <chkLo> <sizeHi> <sizeLo> F7
    //   checksum = 14-bit sum of the encoded payload bytes (MSB bytes included)
    //   size     = payload length + 5 (checksum, size and F7)
    // Same rules buildSysexMessage writes and the AR checks on receive.
    // Returns null when the frame is intact, or a short error message.
    function checkSysexFrame(syx) {
      const n = syx.length;
      if (n < 16) return 'message too short';
      if (syx[n - 1] !== SYSEX_END) return 'missing end byte';
      let sum = 0;
      for (let i = 10; i < n - 5; i++) sum += syx[i];
      sum &= 0x3FFF;
      const chk = (syx[n - 5] << 7) | syx[n - 4];
      if (sum !== chk) return 'checksum mismatch (corrupted or truncated transfer)';
      const size = (syx[n - 3] << 7) | syx[n - 2];
      if (size !== n - 10) return 'length field mismatch (corrupted or truncated transfer)';
      return null;
    }

    // Decoded sizes of the older firmware layouts (libanalogrytm *_V1..V4_SZ),
    // so the error can say which firmware a dump came from.
    const OLD_LAYOUT_SIZES = {
      pattern: { 0x3386: 'FW1.0x', 0x3395: 'FW1.50–1.61' },
      kit:     { 0x0A87: 'FW1.0x', 0x0A57: 'FW1.31', 0x0A79: 'FW1.45', 0x0A7A: 'FW1.50–1.61' },
      sound:   { 168: 'FW1.50–1.61' },
    };
    const V5_SIZES = { pattern: AR_PATTERN_V5_SZ, kit: AR_KIT_V5_SZ, sound: AR_SOUND_V5_SZ };

    // Check a decoded pattern/kit/sound has the FW1.70+ layout.  Older layouts
    // put every field after the first track at different offsets, so editing
    // and re-sending one would scramble it.  Returns null or an error message.
    function checkRawLayout(kind, raw) {
      const want = V5_SIZES[kind];
      if (raw.length !== want) {
        const fw = OLD_LAYOUT_SIZES[kind][raw.length];
        return fw
          ? kind + ' is in the ' + fw + ' format — re-save it on FW1.70 or newer'
          : kind + ' has an unknown size (' + raw.length + ' bytes, expected ' + want + ')';
      }
      return null;
    }

    // ─── Build complete sysex message from raw + metadata ────────────────────

    function buildSysexMessage(raw, meta) {
      const { data, checksum } = encodeSysex8to7(raw);
      const chkHi = (checksum >> 7) & 0x7F;
      const chkLo = checksum & 0x7F;
      const dataSz = data.length + 2 + 2 + 1; // payload + chksum + datasize + F7
      const dsHi = (dataSz >> 7) & 0x7F;
      const dsLo = dataSz & 0x7F;

      const syx = new Uint8Array(10 + data.length + 5);
      syx[0] = SYSEX_START;
      syx[1] = 0x00;
      syx[2] = AR_ELEKTRON_MFR_1;
      syx[3] = AR_ELEKTRON_MFR_2;
      syx[4] = AR_PRODUCT_ID;
      syx[5] = meta.devId;
      syx[6] = meta.dumpId;
      syx[7] = meta.verHi;
      syx[8] = meta.verLo;
      syx[9] = meta.objNr;
      syx.set(data, 10);
      const t = 10 + data.length;
      syx[t]     = chkHi;
      syx[t + 1] = chkLo;
      syx[t + 2] = dsHi;
      syx[t + 3] = dsLo;
      syx[t + 4] = SYSEX_END;
      return syx;
    }

    // ─── Track length ─────────────────────────────────────────────────────────
    // Number of steps track t plays (1–64) — the one rule for the grid, the
    // step panel, the preview and the MIDI export.
    //   Advanced scale mode: the track's own length.
    //   Normal mode: one length for the whole pattern, the master length when
    //   it holds one (2–64).  INF, 1024 or more than 64 cannot be a normal-mode
    //   length; then the track's own step count is taken, not a guess.
    function patternTrackSteps(raw, t) {
      const own = raw[4 + t * AR_TRACK_V5_SZ + NUM_STEPS_OFFSET] || 16;
      const ownSteps = Math.max(1, Math.min(64, own));
      if (raw[SCALE_MODE_OFFSET]) return ownSteps;
      const m = (raw[MASTER_LENGTH_OFFSET] << 8) | raw[MASTER_LENGTH_OFFSET + 1];
      return (m >= 2 && m <= 64) ? m : ownSteps;
    }

    // ─── Swing ────────────────────────────────────────────────────────────────
    // Delay, in the units of stepDur, that swing adds to a step with these
    // trig flags.  The SWING flag is the pattern's swing mask: a step that
    // carries it is delayed by (swing% − 50)/50 of a step, wherever it sits —
    // not only the even-numbered steps that carry it by default.
    function patternSwingDelay(flags, swingAmount, stepDur) {
      return ((flags & AR_TRIG_SWING) !== 0 && swingAmount > 0) ? (swingAmount / 50) * stepDur : 0;
    }

    // ─── Trig flags from packed 14-bit bitstream ──────────────────────────────

    function getTrigFlags(trigBits, stepIdx) {
      const startBit = 14 * stepIdx;
      const numBits  = 14;
      let r        = 0;
      let byteOff  = startBit >> 3;
      let bitOff   = startBit - (byteOff << 3);
      let outShift = numBits;
      let bitsLeft = numBits;

      while (bitsLeft > 0) {
        const bitsAvail = 8 - bitOff;
        if (bitsLeft < bitsAvail) {
          outShift -= bitsLeft;
          r |= ((trigBits[byteOff] >> (bitsAvail - bitsLeft)) & ((1 << bitsLeft) - 1)) << outShift;
          bitsLeft = 0;
        } else {
          outShift -= bitsAvail;
          r |= (trigBits[byteOff] & ((1 << bitsAvail) - 1)) << outShift;
          bitsLeft -= bitsAvail;
          bitOff    = 0;
          byteOff++;
        }
      }
      return r;
    }

    function setTrigFlags(trigBits, stepIdx, val) {
      const startBit = 14 * stepIdx;
      const numBits  = 14;
      let byteOff  = startBit >> 3;
      let bitOff   = startBit - (byteOff << 3);
      let srcShift = numBits;
      let bitsLeft = numBits;

      while (bitsLeft > 0) {
        const bitsAvail = 8 - bitOff;
        if (bitsLeft < bitsAvail) {
          const shift = bitsAvail - bitsLeft;
          const mask  = ((1 << bitsLeft) - 1) << shift;
          srcShift -= bitsLeft;
          trigBits[byteOff] = (trigBits[byteOff] & ~mask) | (((val >> srcShift) & ((1 << bitsLeft) - 1)) << shift);
          bitsLeft = 0;
        } else {
          const mask = (1 << bitsAvail) - 1;
          srcShift -= bitsAvail;
          trigBits[byteOff] = (trigBits[byteOff] & ~mask) | ((val >> srcShift) & mask);
          bitsLeft -= bitsAvail;
          bitOff    = 0;
          byteOff++;
        }
      }
    }

    // ─── Plock parsing ────────────────────────────────────────────────────────
    // Scans plock_seqs sequentially and populates AR.state.pattern.plocks via
    // AR.loadPlocks.  Returns a plockMap[track][step] presence array for renderGrid.
    //
    // Fine-companion pairing: the scan tracks the last coarse slot seen.  When a
    // fine slot (type=0x80, track=0x80) appears, it is paired with that preceding
    // coarse slot.  An unused/invalid slot resets tracking, so a fine slot is only
    // valid when it immediately follows its coarse slot with no gaps.

    function parsePlocks(raw) {
      const values = Array.from({length: AR_NUM_TRACKS}, () => new Map());
      const fine   = Array.from({length: AR_NUM_TRACKS}, () => new Map());
      const map    = Array.from({length: AR_NUM_TRACKS}, () => new Uint8Array(AR_NUM_STEPS));

      const end = PLOCK_SEQS_BASE + NUM_PLOCK_SEQS * PLOCK_SEQ_SZ;
      if (raw.length >= end) {
        let lastCoarseType = -1, lastCoarseTrk = -1;

        for (let si = 0; si < NUM_PLOCK_SEQS; si++) {
          const base   = PLOCK_SEQS_BASE + si * PLOCK_SEQ_SZ;
          const plType = raw[base];
          const trkNr  = raw[base + 1];

          // Fine companion: type=PLOCK_FINE_FLAG, track=PLOCK_FINE_FLAG — pair with preceding coarse
          if (plType === PLOCK_FINE_FLAG && trkNr === PLOCK_FINE_FLAG && lastCoarseTrk < 0) {
            // Orphaned fine slot — no preceding coarse to pair with; skip it
            setStatus('warn: orphaned fine plock at slot ' + si + ' (no preceding coarse)');
            continue;
          }
          if (plType === PLOCK_FINE_FLAG && trkNr === PLOCK_FINE_FLAG && lastCoarseTrk >= 0) {
            let arr = fine[lastCoarseTrk].get(lastCoarseType);
            if (!arr) { arr = new Uint8Array(AR_NUM_STEPS).fill(PLOCK_NO_VALUE); fine[lastCoarseTrk].set(lastCoarseType, arr); }
            for (let s = 0; s < AR_NUM_STEPS; s++) {
              const v = raw[base + 2 + s];
              if (v !== PLOCK_NO_VALUE) arr[s] = v;
            }
            continue;
          }

          if (plType === PLOCK_TYPE_UNUSED || trkNr === PLOCK_TYPE_UNUSED || trkNr >= AR_NUM_TRACKS) {
            lastCoarseType = -1; lastCoarseTrk = -1;
            continue;
          }

          lastCoarseType = plType; lastCoarseTrk = trkNr;

          let arr = values[trkNr].get(plType);
          if (!arr) { arr = new Uint8Array(AR_NUM_STEPS).fill(PLOCK_NO_VALUE); values[trkNr].set(plType, arr); }

          for (let s = 0; s < AR_NUM_STEPS; s++) {
            const v = raw[base + 2 + s];
            if (v !== PLOCK_NO_VALUE) { arr[s] = v; map[trkNr][s] = 1; }
          }
        }
      }

      AR.loadPlocks(values, fine);
      return map;
    }

    function scanSoundLocks(raw) {
      const slots = new Set();
      for (let t = 0; t < AR_NUM_TRACKS; t++) {
        const trackBase = 4 + t * AR_TRACK_V5_SZ;
        for (let s = 0; s < AR_NUM_STEPS; s++) {
          const v = raw[trackBase + SOUND_LOCK_OFFSET + s];
          if (v !== SOUND_LOCK_NONE) slots.add(v);
        }
      }
      return slots;
    }
