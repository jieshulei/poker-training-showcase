import { TABLE_MODES, TABLE_SKINS, isSkin, type TableMode, type TableAppearance, type TableSkin } from '../tableAppearance'

function MiniTable({mode, color}: {mode:TableMode; color:string}) {
  return <svg className="mini-table" viewBox="0 0 112 70" aria-hidden="true">
    <rect width="112" height="70" rx="7" fill={mode==='focus'?'#191b32':mode==='lounge'?'#3b241a':'#15252d'}/>
    {mode==='traditional' ? <>
      <ellipse cx="56" cy="35" rx="49" ry="26" fill={color} stroke="#b8a47c" strokeWidth="2"/>
      <ellipse cx="56" cy="35" rx="40" ry="20" fill="none" stroke="#fff" opacity=".26"/>
      {[[13,24],[13,46],[35,11],[77,11],[99,24],[99,46],[31,57],[81,57]].map(([x,y])=>
        <circle key={x+'-'+y} cx={x} cy={y} r="4.4" fill="#293e45" stroke="#c4d3cc"/>)}
    </> : mode==='focus' ? <>
      <rect x="25" y="4" width="62" height="62" rx="4" fill="#303057"/>
      {[12,23,34,45,56].map(y=><g key={y}><circle cx="8" cy={y} r="3.2" fill={y===23?'#c6ff84':'#7e7d9b'}/><path d={'M14 '+y+'h6'} stroke="#9b9ab2" strokeWidth="2"/></g>)}
      {['#595b76','#c0f77c','#aca1ff'].map((fill,i)=><rect key={fill} x="91" y={17+i*13} width="17" height="10" rx="2" fill={fill}/>)}
    </> : <>
      <path d="M0 28Q56 6 112 28V70H0Z" fill="#11634d"/>
      <path d="M0 28Q56 6 112 28" fill="none" stroke="#d29853" strokeWidth="3"/>
      {[11,33,56,79,101].map((x,i)=><circle key={x} cx={x} cy={10+Math.abs(i-2)*4} r="6" fill="#362822" stroke="#ffc786"/>)}
    </>}
    {[0,1,2,3,4].map(i=><rect key={i} x={34+i*9} y={mode==='lounge'?30:28} width="7" height="11" rx="1.4" fill={i<3?'#fff6e8':'#ffffff33'}/>)}
    <g transform={mode==='lounge'?'translate(56 59) scale(1.55)':'translate(56 56)'}>
      <rect x="-9" y="-7" width="10" height="14" rx="1.5" fill="#fff" transform="rotate(-12)"/>
      <rect x="-1" y="-7" width="10" height="14" rx="1.5" fill="#fff1d1" transform="rotate(12)"/>
      <path d="M3 -4l2 3-2 3-2-3Z" fill="#c2323d"/>
    </g>
  </svg>
}

export function TablePicker({value,skin,onChange}:{
  value:TableAppearance;skin:TableSkin;onChange:(value:TableAppearance)=>void
}) {
  const mode = isSkin(value) ? 'traditional' : value
  const color = TABLE_SKINS.find(item=>item.id===skin)!.color
  return <section className="sheet__section table-picker" aria-label="牌桌外观">
    <fieldset>
      <legend>牌桌模式</legend>
      <div className="mode-options">
        {TABLE_MODES.map(item=><label key={item.id}>
          <input type="radio" name="table-mode" value={item.id} checked={item.id===mode}
            onChange={()=>onChange(item.id==='traditional'?skin:item.id)}/>
          <MiniTable mode={item.id} color={color}/>
          <span>{item.label}</span>
        </label>)}
      </div>
    </fieldset>
    <p className="mode-help">切换模式保留当前手牌、筹码和训练记录。</p>
    {mode==='traditional' && <fieldset className="skin-picker">
      <legend>经典牌桌外观</legend>
      <div className="skin-options">
        {TABLE_SKINS.map(item=><label key={item.id}>
          <input type="radio" name="table-skin" value={item.id} checked={item.id===value}
            onChange={()=>onChange(item.id)}/>
          <i aria-hidden="true" style={{backgroundColor:item.color}}/>
          <span>{item.label}</span>{item.id==='club' && <small>默认</small>}
        </label>)}
      </div>
    </fieldset>}
  </section>
}
