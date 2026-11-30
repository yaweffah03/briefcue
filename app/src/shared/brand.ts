declare const __BRIEFCUE_BUILD__: boolean

export const briefcueBuild = typeof __BRIEFCUE_BUILD__ !== 'undefined' && __BRIEFCUE_BUILD__
export const appName = briefcueBuild ? 'Briefcue' : 'Yogurt'
