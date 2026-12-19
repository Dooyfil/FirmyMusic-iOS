'use strict';
/* FirmyPower karaoke engine — общий для приложения и Dynamic Island. */
(function (global) {
  function clamp01(v) { return Math.max(0, Math.min(1, Number(v) || 0)); }
  function isSpace(ch){ return /\s/.test(ch||''); }
  function makeChars(text) {
    const s = String(text || '');
    const chars = [];
    for (let i = 0; i < s.length; i++) {
      chars.push({ ch: s[i], start: i / Math.max(1,s.length), end: (i + 1) / Math.max(1,s.length), wi: -1 });
    }
    let wi = -1; let inWord=false;
    for(let i=0;i<chars.length;i++){
      if(!isSpace(chars[i].ch)){
        if(!inWord){ wi++; inWord=true; }
        chars[i].wi = wi;
      } else {
        inWord=false;
      }
    }
    return chars;
  }
  function render(el, text, progress) {
    if (!el) return;
    const t = String(text || '');
    const p = clamp01(progress);
    let box = el._firmyKara;
    if (!box || box.text !== t) {
      box = { text: t, chars: makeChars(t), refs: [] };
      el._firmyKara = box;
      el.innerHTML = '<span class="k-line"><span class="k-chars"></span></span>';
      const host = el.querySelector('.k-chars');
      for (let i = 0; i < t.length; i++) {
        const sp = document.createElement('span');
        sp.className = 'k-char k-next';
        sp.style.setProperty('--i', String(i));
        sp.textContent = t[i];
        host.appendChild(sp);
        box.refs.push(sp);
      }
    }
    let activeIdx = -1;
    for(let i=0;i<box.chars.length;i++){
      const c=box.chars[i];
      if(p >= c.start && p < c.end){ activeIdx=i; break; }
    }
    if(activeIdx===-1 && p>=1 && box.chars.length) activeIdx = box.chars.length-1;
    if(activeIdx===-1 && p>0){
      for(let i=box.chars.length-1;i>=0;i--){ if(p>=box.chars[i].start){ activeIdx=i; break; } }
    }
    const activeWord = activeIdx>=0 ? box.chars[activeIdx].wi : -1;

    // Ранний выход: классы символов меняются ТОЛЬКО вместе с активным
    // символом/словом. Рендер зовётся 4 раза в секунду всю песню —
    // без этой проверки мы читали и писали className у каждого символа
    // на каждом тике, даже когда ничего не изменилось.
    if(box.lastIdx === activeIdx && box.lastWord === activeWord && box.refs.length) return;

    for (let i = 0; i < box.refs.length; i++) {
      const c = box.chars[i];
      let cls = 'k-next';
      if (p >= c.end) cls = 'k-done';
      else if (p >= c.start) cls = 'k-hot';
      if(activeWord>=0 && c.wi===activeWord && !isSpace(c.ch)){
        cls = (p >= c.end) ? 'k-done k-word' : 'k-hot k-word';
      }
      const full = 'k-char ' + cls;
      if (box.refs[i].className !== full) box.refs[i].className = full;
    }
    box.lastIdx = activeIdx;
    box.lastWord = activeWord;
  }
  global.FirmyKaraoke = { render: render };
})(typeof window !== 'undefined' ? window : globalThis);
