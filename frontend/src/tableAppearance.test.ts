import {afterEach,describe,expect,it,vi} from 'vitest'
import {loadTableAppearance,loadTableSkin,saveTableAppearance,TABLE_SKINS} from './tableAppearance'

const key='poker-training:table-appearance'
afterEach(()=>{
  vi.restoreAllMocks()
  localStorage.clear()
  history.replaceState(null,'','/')
})

describe('牌桌模式与经典桌布',()=>{
  it.each(TABLE_SKINS)('原有的 $label 可以在切换模式后恢复',({id})=>{
    localStorage.setItem(key,id)
    expect(loadTableAppearance()).toBe(id)
    saveTableAppearance('focus')
    expect(loadTableAppearance()).toBe('focus')
    saveTableAppearance('lounge')
    expect(loadTableSkin()).toBe(id)
    saveTableAppearance(loadTableSkin())
    expect(loadTableAppearance()).toBe(id)
  })
  it('试玩入口只临时指定布局，手动选择后以用户设置为准',()=>{
    saveTableAppearance('ring')
    history.replaceState(null,'','/?view=lounge&source=local#hand')
    expect(loadTableAppearance()).toBe('lounge')
    expect(loadTableSkin()).toBe('ring')
    saveTableAppearance('focus')
    expect(location.search+location.hash).toBe('?source=local#hand')
    expect(loadTableAppearance()).toBe('focus')
    expect(loadTableSkin()).toBe('ring')
  })
  it('未知旧值回到青金绒面',()=>{
    localStorage.setItem(key,'unknown')
    expect(loadTableAppearance()).toBe('club')
  })
  it('存储不可用时仍可打开牌桌',()=>{
    vi.spyOn(Storage.prototype,'getItem').mockImplementation(()=>{throw new Error('disabled')})
    vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('disabled')})
    expect(loadTableAppearance()).toBe('club')
    expect(()=>saveTableAppearance('focus')).not.toThrow()
  })
})
