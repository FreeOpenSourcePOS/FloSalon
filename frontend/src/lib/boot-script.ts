/** Where the last applied look and language are kept (see store/prefs.ts). */
export const PREFS_KEY = 'flosalon_prefs';

/** Runs in <head> before the first paint, so it must not depend on any bundle. */
export const BOOT_SCRIPT = `(function(){var r=document.documentElement,p=null;
try{p=JSON.parse(localStorage.getItem(${JSON.stringify(PREFS_KEY)}))}catch(e){}
if(p&&p.tokens){r.lang=p.lang;r.dir=p.dir;
if(p.mode==='dark'||(p.mode==='system'&&matchMedia('(prefers-color-scheme: dark)').matches))r.classList.add('dark');
for(var k in p.tokens)r.style.setProperty(k,p.tokens[k])}
else{r.classList.add('booting');setTimeout(function(){r.classList.remove('booting')},6000)}})();`;
