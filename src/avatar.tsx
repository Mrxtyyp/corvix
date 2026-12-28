import lead from './avatars/lead.svg'
import dev from './avatars/dev.svg'
import qa from './avatars/qa.svg'
import arch from './avatars/arch.svg'
import art from './avatars/art.svg'
import pm from './avatars/pm.svg'

const icons: Record<string, string> = { code: dev, check: qa, layers: arch, pen: art, compass: pm, dev, qa, arch, analyst: pm }
export function Avatar({ icon }: { icon?: string }) {
  return <img className="desk-avatar" src={icon && Object.hasOwn(icons, icon) ? icons[icon] : lead} alt="" />
}
