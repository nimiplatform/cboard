import messages from './zh-CN.json';

// Keep board-specific wording separate from the JSON replaced by Crowdin.
const boardMessages = {
  ...messages,
  'cboard.symbol.body': '身体',
  'cboard.symbol.weather': '天气',
  'cboard.symbol.plants': '植物',
  'cboard.symbol.position': '方位',
  'cboard.symbol.actions': '动作',
  'symbol.buildingFurniture.furniture': '家具',
  'cboard.symbol.numbers': '数字',

  'symbol.foodVegetablesAndSalads.vegetables': '蔬菜',
  'symbol.foodEggs.boiledEgg': '水煮蛋',
  'symbol.foodPoultry.poultry': '禽肉',
  'symbol.foodMealsAndSnacks.hotDog': '热狗',
  'symbol.foodKitchenItems.pepperMill': '胡椒研磨器',
  'symbol.foodKitchenItems.salt': '盐',
  'symbol.foodIngredients.tomatoSauce': '番茄酱',
  'symbol.foodMealsAndSnacks.sandwich': '三明治',
  'symbol.foodPastasAndRice.noodles': '面条',
  'symbol.foodVegetablesAndSalads.chips': '薯条',

  'cboard.symbol.iHavePainIn': '我疼的部位是',
  'symbol.healthcareMedicalConditions.itch': '痒',
  'symbol.healthcareBodyParts.back': '背部',
  'symbol.healthcareBodyParts.thumb': '拇指',
  'symbol.healthcareBodyParts.toeNail': '脚趾甲',
  'symbol.healthcareBodyParts.knee': '膝盖'
};

export default boardMessages;
