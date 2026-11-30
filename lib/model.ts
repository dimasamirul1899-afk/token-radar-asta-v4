// Radar 5: every score and plan is derived from the sealed snapshot.
export const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
export function median(values) {
  const v = [...values].sort((a,b)=>a-b), m = Math.floor(v.length/2);
  return v.length ? (v.length%2 ? v[m] : (v[m-1]+v[m])/2) : 0;
}
// Gregorian civil-day arithmetic: no runtime clock or Date dependency.
export function civilDay(iso) {
  let [y,m,d] = iso.slice(0,10).split('-').map(Number);
  y -= m<=2 ? 1 : 0;
  const era=Math.floor(y/400), yo=y-era*400;
  return era*146097+yo*365+Math.floor(yo/4)-Math.floor(yo/100)+Math.floor((153*(m+(m>2?-3:9))+2)/5)+d-1;
}
export const recordsNoToken = p => p.gecko_id===null && p.symbol===null && p.mcap_usd===null;
export const comparablesMultiple = peers => clamp(median(peers.map(p=>p.mcap_usd/p.tvl_usd)),.05,1.5);
export const momentumFactor = (move, baseline) => clamp(1+.5*((move??0)-baseline)/100,.7,1.6);
export function launchWindowFactor(age) {
  if(age<=900) return .7+.3*age/900;
  return 1-.2*clamp((age-900)/1100,0,1);
}
export function scaleFactor(p, category) {
  const below=category.filter(q=>q.tvl_usd<p.tvl_usd).length;
  const equal=category.filter(q=>q.tvl_usd===p.tvl_usd).length;
  return category.length===1 ? 1 : clamp(.8+.4*(below+(equal-1)/2)/(category.length-1),.8,1.2);
}
export const convictionFactor = count => count<3 ? .85 : 1;
export function impliedValue(p, context) {
  const group=context.groups.get(p.category), local=group.filter(q=>!recordsNoToken(q)&&q.mcap_usd>0);
  // Positive market caps are required for an interpretable market-cap / TVL ratio.
  const peers=local.length>=3 ? local : context.live;
  const age=p.listed_at ? Math.max(0,civilDay(context.as_of)-civilDay(p.listed_at)) : context.medianAge;
  const factors={multiple:comparablesMultiple(peers), momentum:momentumFactor(p.change_7d,median(group.map(q=>q.change_7d??0))), window:launchWindowFactor(age), scale:scaleFactor(p,group), conviction:convictionFactor(local.length)};
  const value=Math.max(1,Math.round(p.tvl_usd*Object.values(factors).reduce((a,b)=>a*b,1)));
  return {factors,age_days:age,age_imputed:!p.listed_at,implied_value_usd:value,comparable_count:local.length,comparable_scope:local.length>=3?'category':'global',raw_comparable_median:median(peers.map(q=>q.mcap_usd/q.tvl_usd)),category_move:median(group.map(q=>q.change_7d??0)),category_peer_slugs:local.map(q=>q.slug),peer_slugs:peers.map(q=>q.slug)};
}
export function farmSteps(p, age) {
  const chain=p.chains[0]??'the listed network', gas=chain==='Ethereum'?8:chain==='Bitcoin'?3:chain==='Solana'?.05:.5;
  const capital=p.tvl_usd>=1e9?250:p.tvl_usd>=1e8?100:50, hold=age<180?60:age<900?45:30;
  const c=(p.category??'').toLowerCase();
  let action='inspect the deposit and redemption screens; use the smallest supported unlevered position only if access is open';
  if(/lend|cdp|credit/.test(c)) action='supply the supported stable asset to a lending market; leave borrowing disabled';
  else if(/dex|amm/.test(c)) action='swap $10 of the supported pair, then add the remaining capital to a liquid pool; record both asset balances';
  else if(/stak/.test(c)) action='stake the supported native asset and record the receipt token and withdrawal queue';
  else if(/bridge/.test(c)) action='send a $10 test transfer to a supported destination, confirm receipt, then transfer the remaining budget';
  else if(/derivative|perpetual/.test(c)) action='deposit collateral, test a $10 position at 1x, close it and retain the transaction record';
  else if(/curator|allocator/.test(c)) action='compare the listed curated vault mandates, select an accessible unlevered vault, and deposit the supported asset; record shares and manager fees';
  else if(/yield|vault|aggregator/.test(c)) action='deposit the supported asset into an unlevered vault and record shares and redemption terms';
  else if(/rwa|stable/.test(c)) action='check access restrictions, then mint or acquire the supported asset only if eligible; record redemption terms';
  return [
    `Open ${p.name}'s official app through a verified directory and confirm the ${chain} deployment and ${p.category??'uncategorized'} product. Cost: $0. Time: 10 minutes.`,
    `Fund a dedicated wallet on ${chain} with $${capital} risk capital and reserve $${(gas*6).toFixed(2)} for six transactions. Cost: transfer fees up to $${gas}. Time: 10 minutes.`,
    `For ${p.name}, ${action}. Capital cap: $${capital}; estimated gas $${gas} per action. Time: 20 minutes.`,
    `Test a partial redemption of $5 before adding the full $${capital}; stop if the displayed exit fee exceeds 2%. Cost: estimated $${gas*2} gas plus quoted exit fees. Time: 15 minutes.`,
    `The recorded 7-day TVL move is ${p.change_7d??0}%${p.change_7d===null?' (unreported; modeled as zero)':''}. ${ (p.change_7d??0)<0?'Wait 48 hours and inspect withdrawals before increasing exposure':'Split deployment into two tranches 48 hours apart'}. Cost: $0 review, up to $${gas} extra gas. Time: 10 minutes per review.`,
    `Keep the tested position for a planning window of ${hold} days, based on ${Math.round(age)} tracked days. Check balances and withdrawal terms weekly; no reward eligibility is assumed. Cost: $${capital} exposed capital. Time: 10 minutes weekly for ${hold} days.`,
    `Inspect ${p.name}'s published incentives and eligibility terms; record whether rewards exist before any further transaction. ${recordsNoToken(p)?'The snapshot records no token; do not assume an airdrop.':'A token is recorded; check current incentive rules rather than expecting a launch.'} Cost: $0. Time: 15 minutes.`,
    `After ${hold} days, redeem the remaining position, revoke unused approvals on ${chain}, and reconcile receipts against the $${capital} budget. Cost: estimated $${gas*2} gas plus displayed exit fees. Time: 20 minutes, plus any documented withdrawal queue.`
  ];
}
export function buildRadar(snapshot) {
  const groups=new Map();
  for(const p of snapshot.protocols) {if(!groups.has(p.category)) groups.set(p.category,[]);groups.get(p.category).push(p);}
  const context={groups,as_of:snapshot.as_of,live:snapshot.protocols.filter(p=>!recordsNoToken(p)&&p.mcap_usd>0),medianAge:median(snapshot.protocols.filter(p=>p.listed_at).map(p=>Math.max(0,civilDay(snapshot.as_of)-civilDay(p.listed_at))))};
  const rows=snapshot.protocols.map(p=>{const score=impliedValue(p,context);return {...p,...score,token_status:recordsNoToken(p)?'pre':'live',watchlist:snapshot.watchlist.includes(p.slug),farm_steps:farmSteps(p,score.age_days)};});
  rows.sort((a,b)=>b.implied_value_usd-a.implied_value_usd||(a.slug<b.slug?-1:1));
  rows.forEach((r,i)=>r.rank=i+1);
  return {as_of:snapshot.as_of,rows,watchlist:snapshot.watchlist,model:'radar-5'};
}
