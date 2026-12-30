package nutrition

import java.text.Collator
import java.text.Normalizer
import java.util.Locale

/** The fixed groups of the shopping list, in their default order, with the French and English names that belong to each. */
internal enum class FoodType(val label: String, names: String) {
    PRODUCE("Fruit and vegetables", """
        fruit, légume, vegetable, salade, salad, pomme, apple, pomme de terre, potato, patate, patate douce, sweet potato, poire, pear,
        banane, banana, orange, citron, lemon, citron vert, lime, clémentine, mandarine, tangerine, pamplemousse, grapefruit, fraise,
        strawberry, framboise, raspberry, myrtille, blueberry, mûre, blackberry, cerise, cherry, pêche, peach, nectarine, abricot, apricot,
        prune, plum, raisin, grape, melon, pastèque, watermelon, ananas, pineapple, mangue, mango, kiwi, figue, fig, datte, date, grenade,
        pomegranate, rhubarbe, rhubarb, noix de coco, coconut, avocat, avocado, tomate, tomato, carotte, carrot, oignon, onion, spring onion,
        échalote, shallot, ail, garlic, clove of garlic, poireau, leek, courgette, zucchini, aubergine, eggplant, egg plant, poivron,
        bell pepper, red pepper,
        green pepper, yellow pepper, sweet pepper, piment, chili, chilli, concombre, cucumber, laitue, lettuce, roquette, rocket, arugula,
        mâche, épinard, spinach, chou, cabbage, chou-fleur, cauliflower, brocoli, broccoli, kale, brussels sprout, céleri, celery, fenouil,
        fennel, navet, turnip, panais, parsnip, radis, radish, betterave, beetroot, beet, potiron, pumpkin, potimarron, courge, squash,
        butternut, artichaut, artichoke, asperge, asparagus, champignon, mushroom, haricot, haricot vert, haricot beurre, green bean, bean,
        petit pois, pois, pea, maïs, corn, sweetcorn, endive, blette, chard, gingembre, ginger, basilic, basil, persil, parsley, coriandre,
        coriander, cilantro, menthe, mint, ciboulette, chive, aneth, dill, noix, walnut, noisette, hazelnut, amande, almond, cacahuète,
        peanut, cajou, cashew, pistache, pistachio, nut, châtaigne, chestnut, fève, broad bean, groseille, cassis, herbe fraîche, fresh herb
    """),
    MEAT("Meat and fish", """
        viande, meat, bœuf, beef, bœuf haché, steak, veau, veal, porc, pork, agneau, lamb, poulet, chicken, dinde, turkey, canard, duck,
        lapin, rabbit, jambon, ham, lardon, lard, bacon, saucisse, sausage, saucisson, salami, chorizo, merguez, chipolata, pâté,
        pate de campagne,
        pate en croûte, pate de foie, terrine, rillette, foie, liver, escalope, entrecôte, filet mignon, meatball, rôti, magret, boudin,
        poisson, fish, saumon, salmon, thon, thon à l'huile, thon mayonnaise, tuna,
        tuna in oil, tuna mayonnaise, tuna mayo, sardine à l'huile,
        cabillaud, cod, colin, hake, truite, trout, sardine, maquereau, mackerel, anchois, anchovy, crevette, shrimp, prawn, moule, mussel,
        huître, oyster, crabe, crab, calamar, squid, fruits de mer, noix de saint-jacques, scallop, seafood, surimi
    """),
    DAIRY("Dairy and eggs", """
        lait, milk, chocolate milk, lait en poudre, milk powder, buttermilk, beurre, butter, crème, cream, crème fraîche, yaourt, yogurt,
        yoghurt,
        fromage, cheese, fromage blanc, petit suisse, skyr, œuf, egg, œuf mayonnaise, egg mayonnaise, mozzarella, parmesan, gruyère,
        emmental, comté, cheddar, feta, ricotta,
        mascarpone, camembert, brie, roquefort, chèvre, raclette, reblochon, halloumi, margarine, riz au lait, rice pudding
    """),
    BAKERY("Bakery", """
        pain, bread, pain au lait, pain au chocolat, baguette, brioche, croissant, bun, bagel, pita, naan, tortilla, wrap, toast, biscotte,
        loaf, loaves, biscuit, cookie, cake, gâteau, tarte, tart, pie, muffin, chapelure, breadcrumb, pâte feuilletée, pâte brisée,
        pâte sablée, pâte à pizza, puff pastry, pastry, pizza dough, feuille de brick, cracker
    """),
    GRAINS("Pasta, rice and grains", """
        pâtes, pasta, spaghetti, macaroni, penne, fusilli, tagliatelle, linguine, lasagne, coquillette, ravioli, tortellini, gnocchi,
        nouille, noodle, vermicelle, riz, rice, semoule, semolina, couscous, boulgour, bulgur, quinoa, blé, wheat, orge, barley, polenta,
        avoine, oat, flocon, muesli, granola, céréale, cereal, farine, flour, bread flour, cake flour, lentille, lentil, pois chiche,
        chickpea, pois cassé, split pea, légume sec, haricot sec, haricot rouge, haricot blanc, haricot noir, kidney bean, black bean,
        white bean, butter bean
    """),
    CANNED("Canned goods and sauces", """
        sauce, sauce tomate, tomato sauce, cheese sauce, sauce soja, soy sauce, coulis, concentré, purée, paste, tomate pelée,
        tomate concassée, peeled tomato, chopped tomato, passata, baked bean, pesto, soupe, soup, velouté, bouillon, broth, stock,
        lait de coco, coconut milk,
        crème de coco, coconut cream, pâte de curry, compote, olive, houmous, hummus, fruit au sirop, pêche au sirop, poire au sirop,
        ananas au sirop, water chestnut
    """),
    CONDIMENTS("Spices and condiments", """
        sel, salt, poivre, pepper, black pepper, épice, spice, herbe, herb, herbe de provence, thym, thyme, romarin, rosemary, origan,
        oregano, laurier, bay leaf, bay leaves, sauge, sage, cumin, curry, curcuma, turmeric, paprika, piment d'espelette, cannelle,
        cinnamon, muscade, noix de muscade, nutmeg, girofle, clove, cardamome, cardamom, safran, saffron, vanille, vanilla, huile, oil,
        vinaigre, vinegar, moutarde, mustard, mayonnaise, mayo, ketchup, vinaigrette, tabasco, harissa, cornichon, gherkin, pickle, câpre,
        caper, sucre, sugar, sucre glace, miel, honey, confiture, jam, marmalade, gelée, sirop d'érable, maple syrup, beurre de cacahuète,
        peanut butter, pâte à tartiner, crème de marron, levure, yeast, poudre, powder, bicarbonate, baking soda, maïzena, cornstarch,
        starch, cornflour,
        fécule, cacao, cocoa, sésame, celery salt, garlic salt, onion salt, ground ginger, gingembre moulu, ground coriander,
        dried coriander, coriandre moulue, coriandre séchée, dried basil, basilic séché, dried parsley, persil séché, dried mint,
        menthe séchée, dried chive, ciboulette séchée, dried dill, aneth séché, dried chilli, ground chilli, dried chili, ground chili,
        piment séché, piment moulu
    """),
    FROZEN("Frozen food", """
        glace, crème glacée, ice cream, sorbet, glaçon, ice, ice cube, frite, fries,
        fish finger, poisson pané
    """),
    DRINKS("Drinks", """
        eau, water, coconut water, jus, juice, sirop, syrup, soda, coca, cola, limonade, lemonade, ice tea, bière, beer, ginger beer, vin,
        wine, champagne, prosecco, cidre, cider, rhum, rum, vodka, whisky, whiskey, gin, café, coffee, thé, tea, tisane, infusion,
        chocolat chaud, hot chocolate, smoothie, lait d'amande, almond milk, lait d'avoine, oat milk, lait de soja, soy milk, lait de riz,
        rice milk
    """),
    HOUSEHOLD("Household products", """
        savon, soap, dish soap, liquide vaisselle, washing up liquid, dishwasher, lave-vaisselle, lessive, laundry, detergent,
        adoucissant, softener, nettoyant, cleaner, eau de javel, javel, bleach, vinaigre ménager, éponge, sponge, essuie-tout, paper towel,
        kitchen roll, tea towel, papier toilette, papier hygiénique, toilet paper, papier cuisson, baking paper, papier aluminium, aluminium,
        foil, film alimentaire, cling film, plastic wrap, sac poubelle, bin bag, trash bag, serviette, napkin, mouchoir, tissue, shampooing,
        shampoing,
        shampoo, gel douche, shower gel, dentifrice, toothpaste, brosse à dents, toothbrush, déodorant, crème solaire, sunscreen,
        lait de toilette, coton, cotton, couche, diaper, nappy, rasoir, razor, pile, battery, ampoule, light bulb, bougie, candle,
        litière, cat litter, filtre à café, coffee filter
    """),
    // These names are here because one of their words, or a shorter name, would go to another type.
    OTHER("Other", """
        chocolat, chocolate, chocolat au lait, milk chocolate, bonbon, candy, chips, chips de pomme de terre, potato chips, potato crisps,
        crisps, popcorn, marron glacé, huile essentielle, essential oil, pâte d'amande, dog biscuit, cat food, dog food
    """);

    val names = names.split(',').map { it.trim() }
}

private val marks = Regex("""\p{M}+""")
private val separators = Regex("[^a-z0-9]+")
private val linkWords = setOf("de", "d", "du", "des", "la", "le", "l", "les", "a", "au", "aux", "of")

/** The same form for the singular and the plural, in both languages. It is only for comparison, and is not always a real word. */
private fun singular(word: String): String {
    if (word.length <= 3) return word
    val single = if (word.endsWith("oes")) word.dropLast(2) else word.removeSuffix("s").removeSuffix("x")
    return when {
        single.length > 3 && single.endsWith("ie") -> single.dropLast(2) + "y"
        // "Chillies" is a plural of "chilli".
        single.length > 3 && single.endsWith("i") -> single.dropLast(1) + "y"
        single.endsWith("che") || single.endsWith("she") -> single.dropLast(1)
        else -> single
    }
}

/** Only its last accent tells "pâté" from "pâtes", so it becomes another word for the same food before the accents go. */
private val pate = Regex("""(?<![\p{L}\p{M}])pa\u0302?te\u0301s?(?![\p{L}\p{M}])""")

/** The words that matter in a name, without capital letters, accents, ligatures, and plurals. */
private fun words(name: String): List<String> =
    Normalizer.normalize(name.lowercase(Locale.ROOT), Normalizer.Form.NFKD).replace(pate, "terrine").replace(marks, "")
        .replace("œ", "oe").replace("æ", "ae").split(separators).filter { it.isNotEmpty() && it !in linkWords }.map(::singular)

/** Decides alone, whatever the rest of the name says: frozen peas are with the frozen food. */
private val conservation = listOf("surgelé", "surgelée", "congelé", "congelée", "frozen").associate { words(it) to FoodType.FROZEN } +
    listOf("en conserve", "en boîte", "canned", "tinned", "in syrup").associate { words(it) to FoodType.CANNED }

/** What a name is, when the other words only say what it is made of: "orange juice" is a juice. */
private val products = listOf(
    "sauce", "soupe", "soup", "velouté", "bouillon", "broth", "stock", "coulis", "concentré", "purée", "paste", "compote", "jus", "juice",
    "sirop", "syrup", "soda", "tea", "tisane", "infusion", "huile", "oil", "vinaigre", "vinegar", "confiture", "jam", "poudre", "powder",
    "yaourt", "yogurt", "yoghurt", "fromage", "cheese", "pain", "bread", "bun", "biscuit", "cookie", "cake", "gâteau", "tarte", "tart",
    "pie", "noodle", "farine", "flour", "sorbet", "chips", "crisps", "savon", "soap", "shampooing", "shampoing", "shampoo", "cleaner",
    "dishwasher", "starch", "fécule",
).map(::words).toSet()

/** Like a product, but a product beside it says more: "tomato pasta" is a pasta, and "pasta sauce" is a sauce. */
private val dishes = listOf("pasta", "tortilla", "ravioli", "tortellini", "gnocchi", "lasagne", "ketchup", "mayonnaise", "mayo").map(::words).toSet()

private val typesByWords: Map<List<String>, FoodType> = buildMap {
    for (type in FoodType.entries) for (name in type.names) {
        val previous = put(words(name), type)
        check(previous == null || previous == type) { "$name is in $previous and in $type." }
    }
}

private val longestName = typesByWords.keys.maxOf { it.size }

/** The type of the longest known name inside [name]. Between names of the same length, a product wins, then a dish, then the first one. */
internal fun recognizedType(name: String): FoodType {
    val words = words(name)
    fun parts(length: Int) = words.windowed(length)
    for (length in 1..2) parts(length).firstNotNullOfOrNull { conservation[it] }?.let { return it }
    for (length in longestName downTo 1) {
        val known = parts(length).filter { it in typesByWords }
        val best = known.firstOrNull { it in products } ?: known.firstOrNull { it in dishes } ?: known.firstOrNull()
        if (best != null) return typesByWords.getValue(best)
    }
    return FoodType.OTHER
}

private val typesByKey = FoodType.entries.associateBy { catalogKey(it.label) }

/** The group of an entry: the section that a parent chose, or else the type that its name gives. */
internal fun groupOf(section: String?, name: String): String =
    if (section == null) recognizedType(name).label else typesByKey[catalogKey(section)]?.label ?: section

/**
 * Every group that a list can show: first those whose key is in [ordered], in that order, then the others in the default order.
 * The default order is the fixed types, the other [sections] of the household, then Other.
 */
internal fun groupNames(sections: List<String>, ordered: List<String> = emptyList()): List<String> {
    val fixed = FoodType.entries.map { it.label } - FoodType.OTHER.label
    val own = sections.filter { catalogKey(it) !in typesByKey }.sortedWith(Collator.getInstance(Locale.ROOT))
    val names = (fixed + own + FoodType.OTHER.label).associateBy(::catalogKey)
    return (ordered.filter { it in names } + names.keys).distinct().map(names::getValue)
}
