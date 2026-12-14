// priority: -100000

// Data export for the st-production-planer website. Temporary: delete it once the export is done.
//
// Copy this file to <game folder>/kubejs/server_scripts/ and create the empty folder
// <game folder>/kubejs/planner_export/. It runs once when a world finishes loading and writes
// machines, recipe types and display names there. It does nothing while
// kubejs/planner_export/report.json exists; delete that file to export again.

ServerEvents.loaded(function () {
    var OUT = 'kubejs/planner_export/'

    if (JsonIO.read(OUT + 'report.json') != null) {
        return
    }

    var report = { sections: {}, counts: {} }

    function section(name, fn) {
        try {
            JsonIO.write(OUT + name + '.json', fn())
            report.sections[name] = 'ok'
        } catch (e) {
            report.sections[name] = 'FAILED: ' + e
            console.error('[planner_export] ' + name + ' failed: ' + e)
        }
    }

    // GregTech machines: which recipe types each machine runs, and at which tier.
    section('machines', function () {
        var list = []
        GTRegistries.MACHINES.values().forEach(function (def) {
            var entry = { id: String(def.getId()), tier: 0, types: [], multi: false, generator: false }
            try { entry.tier = def.getTier() } catch (e) {}
            try {
                var rts = def.getRecipeTypes()
                if (rts != null) {
                    for (var i = 0; i < rts.length; i++) {
                        if (rts[i] != null) entry.types.push(String(rts[i].registryName))
                    }
                }
            } catch (e) {}
            try {
                // Only multiblock definitions have a pattern factory.
                if (typeof def.getPatternFactory == 'function') {
                    entry.multi = true
                    entry.generator = def.isGenerator() == true
                }
            } catch (e) {}
            list.push(entry)
        })
        report.counts.machines = list.length
        return { machines: list }
    })

    // GregTech recipe types with display name and icon item.
    section('recipe_types', function () {
        var list = []
        GTRegistries.RECIPE_TYPES.values().forEach(function (rt) {
            var id = String(rt.registryName)
            var entry = { id: id }
            try { entry.group = String(rt.group) } catch (e) {}
            try { entry.name = String(Text.translate(id.replace(':', '.')).getString()) } catch (e) {}
            try {
                var supplier = rt.getIconSupplier()
                if (supplier != null) {
                    var stack = supplier.get()
                    if (stack != null && !stack.isEmpty()) entry.icon = String(stack.id)
                }
            } catch (e) {}
            list.push(entry)
        })
        report.counts.recipe_types = list.length
        return { recipe_types: list }
    })

    // Display names for every registered item, including ones hidden from creative tabs.
    section('item_names', function () {
        var names = {}
        var n = 0
        Item.getTypeList().forEach(function (id) {
            try {
                names[String(id)] = String(Item.of(id).getHoverName().getString())
                n++
            } catch (e) {}
        })
        report.counts.item_names = n
        return names
    })

    section('fluid_names', function () {
        var ForgeRegistries = Java.loadClass('net.minecraftforge.registries.ForgeRegistries')
        var names = {}
        var n = 0
        ForgeRegistries.FLUIDS.getEntries().forEach(function (e) {
            try {
                names[String(ForgeRegistries.FLUIDS.getKey(e.getValue()))] = String(e.getValue().getFluidType().getDescription().getString())
                n++
            } catch (err) {}
        })
        report.counts.fluid_names = n
        return names
    })

    JsonIO.write(OUT + 'report.json', report)
    console.info('[planner_export] finished: ' + JSON.stringify(report))
})
