// Na web vložte jednou pomocí externího skriptu s atributem defer.
function refreshNotice() {
  const d=new Date();
  const day=[d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
  for (const item of document.querySelectorAll('[data-vibe="notice"] time[data-from][data-to]')) {
    item.hidden=day<item.dataset.from || day>item.dataset.to;
  }
}
refreshNotice();
setInterval(refreshNotice,60000);
