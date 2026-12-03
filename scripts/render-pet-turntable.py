"""班級寵物「左右轉動」素材：每種寵物每個階段渲染一圈不同角度（normal 表情）。

在 Blender 背景模式執行（不需要 MCP）：
  blender --factory-startup --background --gpu-backend opengl --python scripts/render-pet-turntable.py -- [--kinds cat,dog] [--stages baby,glory] [--frames 24] [--force]

建模沿用 build-pets.py＋evolve-pets.py＋color-pets.py＋refine-pets.py（和 render-pets-mcp.py --refined 相同組合），
鏡頭與燈光固定不動，只把寵物整隻繞垂直軸轉，所以光影方向和原本的圖一致；第 0 格就是原本的正面 3/4 角度。
輸出 art/pets/turntable/{種類}-{階段}-{格數兩位數}.png，再用 scripts/pack-pet-turntable.py 合成橫向長條圖。
"""
import bpy, math, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def opt(name, default=''):
    return argv[argv.index(name) + 1] if name in argv else default

KINDS = ['cat','dog','rabbit','panda','fox','bear','penguin','owl','turtle','dragon','capybara','axolotl','lion','tiger','elephant','giraffe','zebra','monkey','koala','redpanda','raccoon','otter','hedgehog','squirrel','sheep','pig','frog','seal','deer','unicorn']
STAGES = ['baby','junior','grown','glory']
kinds = [k for k in opt('--kinds').split(',') if k] or KINDS
stages = [s for s in opt('--stages').split(',') if s] or STAGES
frames = int(opt('--frames', '24'))
force = '--force' in argv
out = ROOT / 'art/pets/turntable'; out.mkdir(parents=True, exist_ok=True)

# 系統中文介面時新材質節點會被翻成中文，找不到 'Principled BSDF' 會整隻變灰。
bpy.context.preferences.view.use_translate_new_dataname = False
# 背景模式沒有視窗：讓預設場景當 ClassPetsStudio，studio() 就不必切換視窗場景。
bpy.context.scene.name = 'ClassPetsStudio'

source = (ROOT/'art/pets/build-pets.py').read_text(encoding='utf-8-sig')
source = source.replace('    bpy.context.window.scene=scene\n', '    if bpy.context.window: bpy.context.window.scene=scene\n')
source = source.replace('def build(kind,stage,mood):', 'def base_build(kind,stage,mood):')
for name in ['evolve-pets.py', 'color-pets.py', 'refine-pets.py']:
    source += '\n' + (ROOT/'art/pets'/name).read_text(encoding='utf-8-sig')
namespace = {'__name__': 'class_pets_build'}
exec(compile(source, 'class-pets-build', 'exec'), namespace)
build = namespace['build']

started = time.time(); done = 0
for kind in kinds:
    for stage in stages:
        targets = [out/f'{kind}-{stage}-{i:02d}.png' for i in range(frames)]
        if not force and all(t.exists() for t in targets): continue
        scene = build(kind, stage, 'normal')
        pivot = bpy.data.objects.new('CP_TurntablePivot', None)
        scene.collection.objects.link(pivot)
        for obj in list(scene.objects):
            if obj is pivot or obj.type in ('CAMERA', 'LIGHT') or obj.parent is not None: continue
            obj.parent = pivot
            obj.matrix_parent_inverse = pivot.matrix_world.inverted()
        for i, target in enumerate(targets):
            if target.exists() and not force: continue  # 只補拍缺的角度（v3.76.1 從 12 格補成 24 格）
            pivot.rotation_euler = (0, 0, 2 * math.pi * i / frames)
            bpy.context.view_layer.update()
            scene.render.filepath = target.as_posix()
            bpy.ops.render.render(write_still=True)
            done += 1
        print(f'TURNTABLE {kind}-{stage} {frames} frames ({time.time()-started:.0f}s)', flush=True)
print(f'TURNTABLE_COMPLETE {done} renders', flush=True)
