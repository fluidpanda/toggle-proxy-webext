"use strict";

// This function is also executed in the page world, so it must be self-contained.
function installTimezone(timezone, revision, selectedTimezone, expectedOrigin) {
  // A frame may have navigated since the background evaluated its URL.
  if (expectedOrigin !== undefined &&
      expectedOrigin !== (globalThis.origin || location.origin || "")) return;
  if (timezone === null) {
    // A companion isolated-world script evaluates the exclusion list.
    // Accept only this registration's selected zone or the system default.
    const request = "toggle-proxy-webext:timezone-request:" + revision;
    const response = "toggle-proxy-webext:timezone-response:" + revision;
    const receive = event => {
      if (event.detail !== "" && event.detail !== selectedTimezone) return;
      document.removeEventListener(response, receive);
      installTimezone(event.detail, revision);
    };
    document.addEventListener(response, receive);
    document.dispatchEvent(new Event(request));
    return;
  }
  const key = Symbol.for("toggle-proxy-webext.timezone");
  const existing = globalThis[key];
  if (typeof existing === "function") {
    existing(timezone, revision);
    return;
  }
  // Record an off update even if an older registration has not executed yet.
  if (typeof existing === "number" && revision < existing) return;
  if (!timezone) {
    Object.defineProperty(globalThis, key, { configurable: true, value: revision });
    return;
  }

  const NativeDate = globalThis.Date;
  const NativeDateTimeFormat = Intl.DateTimeFormat;
  const nativeParse = NativeDate.parse;
  const nativeMethods = NativeDate.prototype;
  const nativeGetTime = nativeMethods.getTime;
  const nativeSetTime = nativeMethods.setTime;
  const nativeFormatToParts = NativeDateTimeFormat.prototype.formatToParts;
  const getDescriptor = Object.getOwnPropertyDescriptor;
  const defineProperty = Object.defineProperty;
  const apply = Reflect.apply;
  const construct = Reflect.construct;

  let currentTimezone = "";
  let currentRevision = -1;
  let wallFormatter;
  let nameFormatter;
  const patches = [];

  function patch(object, name, value) {
    const original = getDescriptor(object, name);
    if (!original || !original.configurable) return;
    defineProperty(object, name, { ...original, value });
    patches.push({ object, name, original, value });
  }

  function restore() {
    for (const { object, name, original, value } of patches.splice(0).reverse()) {
      // Do not undo a change made by the page after the extension installed its hook.
      if (getDescriptor(object, name)?.value === value) {
        defineProperty(object, name, original);
      }
    }
  }

  function makeFormatter(zone, options) {
    return new NativeDateTimeFormat("en-US", { timeZone: zone, ...options });
  }

  function getWallTime(epoch) {
    if (!Number.isFinite(epoch)) return new NativeDate(NaN);
    const fields = {};
    for (const { type, value } of apply(nativeFormatToParts, wallFormatter, [epoch])) {
      fields[type] = value;
    }
    const year = fields.era === "BC" ? 1 - Number(fields.year) : Number(fields.year);
    const wall = new NativeDate(0);
    wall.setUTCFullYear(year, Number(fields.month) - 1, Number(fields.day));
    wall.setUTCHours(
      Number(fields.hour), Number(fields.minute), Number(fields.second),
      ((epoch % 1000) + 1000) % 1000
    );
    return wall;
  }

  function offsetAt(epoch) {
    return getWallTime(epoch).getTime() - epoch;
  }

  // Compatible disambiguation: earlier instant in an overlap, forward in a gap.
  function wallToEpoch(wall) {
    if (!Number.isFinite(wall)) return NaN;
    const day = 86400000;
    const offsets = new Set([offsetAt(wall - 2 * day), offsetAt(wall), offsetAt(wall + 2 * day)]);
    let exact = Infinity;
    let laterWall = Infinity;
    let laterEpoch = NaN;
    for (const offset of offsets) {
      if (!Number.isFinite(offset)) continue;
      const epoch = wall - offset;
      const result = getWallTime(epoch).getTime();
      if (result === wall) exact = Math.min(exact, epoch);
      if (result > wall && result < laterWall) {
        laterWall = result;
        laterEpoch = epoch;
      }
    }
    return exact !== Infinity ? exact : laterEpoch;
  }

  function parseDate(value) {
    // ISO date-only strings and strings with an explicit offset retain native semantics.
    // Other implementation-specific date strings are left to the native parser.
    const string = `${value}`;
    const localDateTime = /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;
    if (currentTimezone && localDateTime.test(string)) {
      return wallToEpoch(apply(nativeParse, NativeDate, [string + "Z"]));
    }
    return apply(nativeParse, NativeDate, [string]);
  }

  function timezoneOptions(options) {
    if (!currentTimezone || options === null) return options;
    if (options === undefined) return { timeZone: currentTimezone };

    // Preserve explicit time zones and normal property access for other options.
    const source = Object(options);
    const zone = currentTimezone;
    return new Proxy({}, {
      get(_target, name) {
        const value = Reflect.get(source, name, source);
        return name === "timeZone" && value === undefined ? zone : value;
      }
    });
  }

  const dateGetters = {
    getFullYear: "getUTCFullYear", getMonth: "getUTCMonth", getDate: "getUTCDate",
    getDay: "getUTCDay", getHours: "getUTCHours", getMinutes: "getUTCMinutes",
    getSeconds: "getUTCSeconds", getMilliseconds: "getUTCMilliseconds"
  };
  const dateSetters = {
    setFullYear: "setUTCFullYear", setMonth: "setUTCMonth", setDate: "setUTCDate",
    setHours: "setUTCHours", setMinutes: "setUTCMinutes", setSeconds: "setUTCSeconds",
    setMilliseconds: "setUTCMilliseconds"
  };
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (value, length = 2) => String(value).padStart(length, "0");

  function dateString(wall) {
    const year = wall.getUTCFullYear();
    const yearString = (year < 0 ? "-" : "") + pad(Math.abs(year), 4);
    return `${weekdays[wall.getUTCDay()]} ${months[wall.getUTCMonth()]} ${pad(wall.getUTCDate())} ${yearString}`;
  }

  function timeString(epoch, wall) {
    const offset = Math.trunc((wall.getTime() - epoch) / 60000);
    const absolute = Math.abs(offset);
    const sign = offset < 0 ? "-" : "+";
    const gmt = `GMT${sign}${pad(Math.floor(absolute / 60))}${pad(absolute % 60)}`;
    const name = apply(nativeFormatToParts, nameFormatter, [epoch])
      .find(part => part.type === "timeZoneName")?.value || currentTimezone;
    return `${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}:${pad(wall.getUTCSeconds())} ${gmt} (${name})`;
  }

  function dateToString(date, kind) {
    const epoch = apply(nativeGetTime, date, []);
    if (!Number.isFinite(epoch)) return "Invalid Date";
    const wall = getWallTime(epoch);
    if (kind === "toDateString") return dateString(wall);
    if (kind === "toTimeString") return timeString(epoch, wall);
    return `${dateString(wall)} ${timeString(epoch, wall)}`;
  }

  function install() {
    for (const [name, utcName] of Object.entries(dateGetters)) {
      const native = nativeMethods[name];
      patch(nativeMethods, name, function() {
        if (!currentTimezone) return apply(native, this, []);
        return getWallTime(apply(nativeGetTime, this, []))[utcName]();
      });
    }

    for (const [name, utcName] of Object.entries(dateSetters)) {
      const native = nativeMethods[name];
      patch(nativeMethods, name, function(...args) {
        if (!currentTimezone) return apply(native, this, args);
        const epoch = apply(nativeGetTime, this, []);
        const wall = getWallTime(epoch);
        // setFullYear uses local midnight on 1970-01-01 if the original date is invalid.
        const updated = apply(wall[utcName], wall, args);
        return apply(nativeSetTime, this, [wallToEpoch(updated)]);
      });
    }

    const nativeGetYear = nativeMethods.getYear;
    patch(nativeMethods, "getYear", function() {
      if (!currentTimezone) return apply(nativeGetYear, this, []);
      return getWallTime(apply(nativeGetTime, this, [])).getUTCFullYear() - 1900;
    });

    const nativeSetYear = nativeMethods.setYear;
    patch(nativeMethods, "setYear", function(year) {
      if (!currentTimezone) return apply(nativeSetYear, this, [year]);
      const wall = getWallTime(apply(nativeGetTime, this, []));
      let numericYear = +year;
      if (Number.isNaN(numericYear)) return apply(nativeSetTime, this, [NaN]);
      numericYear = Math.trunc(numericYear);
      if (numericYear >= 0 && numericYear <= 99) numericYear += 1900;
      return apply(nativeSetTime, this, [wallToEpoch(wall.setUTCFullYear(numericYear))]);
    });

    const nativeOffset = nativeMethods.getTimezoneOffset;
    patch(nativeMethods, "getTimezoneOffset", function() {
      if (!currentTimezone) return apply(nativeOffset, this, []);
      const epoch = apply(nativeGetTime, this, []);
      const offset = Math.trunc(-offsetAt(epoch) / 60000);
      return offset === 0 ? 0 : offset;
    });

    for (const name of ["toString", "toDateString", "toTimeString"]) {
      const native = nativeMethods[name];
      patch(nativeMethods, name, function() {
        return currentTimezone ? dateToString(this, name) : apply(native, this, []);
      });
    }

    for (const name of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"]) {
      const native = nativeMethods[name];
      patch(nativeMethods, name, function(locales, options) {
        return apply(native, this, [locales, timezoneOptions(options)]);
      });
    }

    const DateProxy = new Proxy(NativeDate, {
      apply(target, receiver, args) {
        if (!currentTimezone) return apply(target, receiver, args);
        return dateToString(new NativeDate(), "toString");
      },
      construct(target, args, newTarget) {
        if (currentTimezone) {
          if (args.length >= 2) args = [wallToEpoch(NativeDate.UTC(...args))];
          else if (typeof args[0] === "string") args = [parseDate(args[0])];
        }
        return construct(target, args, newTarget);
      }
    });
    patch(NativeDate, "parse", parseDate);
    patch(nativeMethods, "constructor", DateProxy);
    patch(globalThis, "Date", DateProxy);

    const DateTimeFormatProxy = new Proxy(NativeDateTimeFormat, {
      apply(target, receiver, args) {
        return apply(target, receiver, [args[0], timezoneOptions(args[1])]);
      },
      construct(target, args, newTarget) {
        return construct(target, [args[0], timezoneOptions(args[1])], newTarget);
      }
    });
    patch(NativeDateTimeFormat.prototype, "constructor", DateTimeFormatProxy);
    patch(Intl, "DateTimeFormat", DateTimeFormatProxy);

    // Keep Temporal.Now consistent on Firefox versions that expose Temporal.
    if (globalThis.Temporal?.Now) {
      const now = globalThis.Temporal.Now;
      const nativeTimeZoneId = now.timeZoneId;
      if (typeof nativeTimeZoneId === "function") {
        patch(now, "timeZoneId", function() {
          return currentTimezone || apply(nativeTimeZoneId, this, []);
        });
      }
      for (const name of ["zonedDateTimeISO", "plainDateTimeISO", "plainDateISO", "plainTimeISO"]) {
        const native = now[name];
        if (typeof native === "function") {
          patch(now, name, function(zone) {
            return apply(native, this, [zone === undefined && currentTimezone ? currentTimezone : zone]);
          });
        }
      }
    }
  }

  function update(zone, newRevision) {
    if (newRevision < currentRevision) return;
    if (zone === currentTimezone) {
      currentRevision = newRevision;
      return;
    }
    if (!zone) {
      currentTimezone = "";
      currentRevision = newRevision;
      restore();
      return;
    }

    // Validate the zone and prepare both formatters before changing anything.
    const newWallFormatter = makeFormatter(zone, {
      calendar: "iso8601", numberingSystem: "latn", era: "short", year: "numeric",
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
      second: "2-digit", hourCycle: "h23"
    });
    const newNameFormatter = makeFormatter(zone, { timeZoneName: "long" });
    const wasActive = Boolean(currentTimezone);
    wallFormatter = newWallFormatter;
    nameFormatter = newNameFormatter;
    currentTimezone = zone;
    currentRevision = newRevision;
    if (!wasActive) install();
  }

  defineProperty(globalThis, key, { configurable: true, value: update });
  update(timezone, revision);
}
