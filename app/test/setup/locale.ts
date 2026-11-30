// The tests are written in US English ("today", "nov 10", 11/10 as month/day), and code given no locale takes the
// computer's: on one set to Dutch, "today" was read as Dutch and search tests failed. The environment can't change
// Node's locale on Windows, so the default is pinned here. Anything that names a locale is unchanged.
const DateTimeFormat = Intl.DateTimeFormat
Intl.DateTimeFormat = new Proxy(DateTimeFormat, {
  construct: (target, [locales, options], newTarget) => Reflect.construct(target, [locales ?? 'en-US', options], newTarget),
  apply: (target, _this, [locales, options]) => target(locales ?? 'en-US', options),
})
