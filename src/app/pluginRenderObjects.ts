import type { RenderObject, RenderObjectArgs } from '@voltex-viewer/plugin-api';

/** A plugin's view of the render objects, which keeps track of the ones it adds */
export class PluginRenderObjects {
    private readonly added = new Set<RenderObject>();
    private readonly views = new WeakMap<RenderObject, RenderObject>();

    view(target: RenderObject): RenderObject {
        let view = this.views.get(target);
        if (!view) {
            view = new Proxy(target, {
                get: (object, key) => {
                    switch (key) {
                        case 'parent': return object.parent && this.view(object.parent);
                        case 'children': return object.children.map(child => this.view(child));
                        case 'addChild': return (args: RenderObjectArgs) => this.add(object, args);
                        case 'removeChild': return (child: RenderObject) => this.remove(object, child);
                        default: return Reflect.get(object, key);
                    }
                },
            });
            this.views.set(target, view);
        }
        return view;
    }

    removeAll(): void {
        for (const object of this.added) {
            object.parent?.removeChild(object);
        }
    }

    private add(parent: RenderObject, args: RenderObjectArgs): RenderObject {
        const dispose = () => {
            this.added.delete(child);
            args.dispose?.call(this.view(child));
        };
        // Inherits from args, as copying it would lose the methods of a class instance
        const child = parent.addChild(Object.assign(Object.create(args), { dispose }));
        this.added.add(child);
        return this.view(child);
    }

    private remove(parent: RenderObject, view: RenderObject): void {
        const child = parent.children.find(child => this.view(child) === view);
        if (child) parent.removeChild(child);
    }
}
